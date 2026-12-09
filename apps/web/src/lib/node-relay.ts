// A same-origin relay to the public Concordium testnet node, for the browser reads that the node's own answer would block.
//
// The browser reads the public node directly first. That node's front end sometimes answers without the CORS headers a browser
// needs, so a read fails at random ("Failed to fetch"). When that happens the page's reader (the core's failover reader, with the
// testnet genesis hash pinned from configuration) tries this relay, which asks the same node from the server, where CORS does not
// apply. The relay is deliberately small:
//   - it talks only to the configured node (the public testnet node unless AA_CCD_NODE_URL says another https one), never to a
//     host named by the request;
//   - it forwards only POSTs of grpc-web calls to the exact methods the app's reader uses (RELAY_METHODS), nothing else: any other
//     path, service or method is a 404 and the node is not contacted;
//   - the request body is capped, the call has a timeout, the answer is capped;
//   - nothing from the visitor's request goes to the node but the body and its content type (no cookies, no other headers), and
//     nothing from the node's answer comes back but the body and the grpc status headers;
//   - a request that a browser says came from another site is refused;
//   - each client address has a token bucket (below): over its limit it gets a 429 with Retry-After.
// The relay cannot switch the reader to another chain: the reader refuses any node that does not report the testnet genesis.

import { RELAY_NAME } from './app/config';

export { RELAY_NAME };
export const NODE_SERVICE = 'concordium.v2.Queries';

/** The gRPC methods of the node's Queries service that the app's readers call (core's GrpcWebChainReader and the nonce and dry run). */
export const RELAY_METHODS: readonly string[] = [
  'GetConsensusInfo',
  'GetBlockInfo',
  'GetBlockChainParameters',
  'GetBlockItemStatus',
  'GetAccountInfo',
  'GetCryptographicParameters',
  'GetInstanceInfo',
  'GetModuleSource',
  'GetTokenInfo',
  'InvokeInstance',
  'GetNextAccountSequenceNumber',
];

export const DEFAULT_NODE = { baseUrl: 'https://grpc.testnet.concordium.com', port: 20000 } as const;
export const MAX_RELAY_REQUEST_BYTES = 32_768;
export const MAX_RELAY_RESPONSE_BYTES = 16 * 1024 * 1024;
export const RELAY_TIMEOUT_MS = 30_000;

const CONTENT_TYPES = ['application/grpc-web+proto', 'application/grpc-web-text'];

export type RelayEnv = Record<string, string | undefined>;

// ---- the limit per visitor ----
//
// Without a limit anyone could use this relay as a free proxy to the node and burn the project's function allowance. A token
// bucket per client address: a burst that covers replaying one receipt (a replay makes a few dozen reads) and a steady rate that
// covers a person pressing "replay" again and again, and no more. A client over its limit gets a 429 with Retry-After, and the
// page's reader treats that as the node not answering (lib/app/chain.ts), which it says in plain words.
//
// BEST EFFORT, PER INSTANCE: the buckets live in the memory of one serverless instance. Another instance, or a cold start, has its
// own, so this bounds a script that hammers one instance and does not give a global guarantee. A global one needs a shared
// store, which this site does not have and does not need for a read-only relay of public data: the other limits (the allow-list,
// the body cap, the timeout) hold on every instance whatever the buckets say.
export const RELAY_BURST = 80;
export const RELAY_REFILL_PER_SECOND = 3;
/** How many client addresses the limiter remembers; past it the idlest are forgotten (their next call starts a full bucket). */
export const RELAY_MAX_CLIENTS = 5000;

const IPISH = /^[0-9a-fA-F:.]{2,45}$/;

/**
 * The client address, from Vercel's forwarded header (the platform sets it and overwrites what a visitor sent), else the usual
 * ones. As in lib/forward.ts the headers are believed on Vercel only (VERCEL=1): anywhere else a visitor can set them, so all
 * requests share one bucket. A request with no usable address shares it too: leaving the header out is no way round the limit.
 */
export function clientOf(headers: Headers, env: RelayEnv): string {
  if (env['VERCEL'] !== '1') return 'unknown';
  const candidates = [
    headers.get('x-vercel-forwarded-for'),
    headers.get('x-real-ip'),
    headers.get('x-forwarded-for')?.split(',')[0],
  ];
  for (const candidate of candidates) {
    const value = candidate?.trim();
    if (value !== undefined && IPISH.test(value)) return value.toLowerCase();
  }
  return 'unknown';
}

export class RelayLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly burst: number = RELAY_BURST,
    private readonly perSecond: number = RELAY_REFILL_PER_SECOND,
    private readonly maxClients: number = RELAY_MAX_CLIENTS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Takes one token for the client: ok, or how many seconds until it has one. */
  take(client: string): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const at = this.now();
    const bucket = this.buckets.get(client) ?? { tokens: this.burst, at };
    const tokens = Math.min(this.burst, bucket.tokens + ((at - bucket.at) / 1000) * this.perSecond);
    this.buckets.delete(client); // re-inserted last: the map is in order of use, so the front is the idlest
    if (tokens < 1) {
      this.buckets.set(client, { tokens, at });
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((1 - tokens) / this.perSecond)) };
    }
    this.buckets.set(client, { tokens: tokens - 1, at });
    while (this.buckets.size > this.maxClients) {
      const idlest = this.buckets.keys().next().value;
      if (idlest === undefined) break;
      this.buckets.delete(idlest);
    }
    return { ok: true };
  }

  get size(): number {
    return this.buckets.size;
  }
}

/** The limiter of this instance, used by the route. */
export const sharedLimiter = new RelayLimiter();

export interface RelayOptions {
  env: RelayEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** When given, each call that gets past the allow-list and the origin check takes a token of its client's bucket. */
  limiter?: RelayLimiter;
}

const json = (status: number, reason: string): Response =>
  new Response(JSON.stringify({ error: 'refused', reason }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

/** The node this relay talks to: from AA_CCD_NODE_URL (https only, with an optional :port), else the public testnet node. */
export function nodeTarget(env: RelayEnv): { baseUrl: string; port: number } | null {
  const raw = env['AA_CCD_NODE_URL'];
  if (raw === undefined || raw === '') return { ...DEFAULT_NODE };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  return { baseUrl: `https://${url.hostname}`, port: url.port === '' ? DEFAULT_NODE.port : Number(url.port) };
}

/** The path segment the browser uses: the SDK appends ":<port>" to its base URL, so the relay's name carries the port. */
export const relaySegment = (port: number): string => `${RELAY_NAME}:${port}`;

async function readCapped(request: Request): Promise<Uint8Array | 'too_large'> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_RELAY_REQUEST_BYTES) return 'too_large';
  const reader = request.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RELAY_REQUEST_BYTES) {
      await reader.cancel();
      return 'too_large';
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Relays one grpc-web call. `params` are the three path segments below /api. The order is the point: the allow-list first (a
 * call that is not on it is a 404 and nothing else happens: no read of the body, no network), then the origin, the content type
 * and the body cap, then the node.
 */
export async function relay(
  request: Request,
  params: { node: string; service: string; method: string },
  options: RelayOptions,
): Promise<Response> {
  // the allow-list first: the service and the method, exactly, and only POST
  if (request.method !== 'POST' || params.service !== NODE_SERVICE || !RELAY_METHODS.includes(params.method))
    return json(404, 'not_found');
  const target = nodeTarget(options.env);
  if (target === null) return json(503, 'not_configured');
  // the first segment must be exactly this relay's name with the configured node's port
  if (params.node !== relaySegment(target.port)) return json(404, 'not_found');

  // a browser says where a request comes from: only this site's own pages may use the relay
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return json(403, 'cross_site');

  const type = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!CONTENT_TYPES.includes(type)) return json(415, 'content_type_not_allowed');

  // the limit comes after everything that is refused for free, and before the body is read and before the node is asked
  if (options.limiter !== undefined) {
    const taken = options.limiter.take(clientOf(request.headers, options.env));
    if (!taken.ok) {
      const limited = json(429, 'rate_limited');
      limited.headers.set('retry-after', String(taken.retryAfterSeconds));
      return limited;
    }
  }

  const body = await readCapped(request);
  if (body === 'too_large') return json(413, 'body_too_large');

  const fetchImpl = options.fetchImpl ?? fetch;
  let upstream: Response;
  try {
    upstream = await fetchImpl(`${target.baseUrl}:${target.port}/${NODE_SERVICE}/${params.method}`, {
      method: 'POST',
      // built from scratch: the content type and the grpc-web marker, nothing the visitor's browser sent
      headers: { 'content-type': type, 'x-grpc-web': '1', accept: type },
      body: body as BodyInit,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(options.timeoutMs ?? RELAY_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return json(timedOut ? 504 : 502, timedOut ? 'node_timeout' : 'node_unreachable');
  }

  const declared = Number(upstream.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_RELAY_RESPONSE_BYTES)
    return json(502, 'node_response_too_large');
  let answer: ArrayBuffer;
  try {
    answer = await upstream.arrayBuffer();
  } catch {
    return json(502, 'node_unreachable');
  }
  if (answer.byteLength > MAX_RELAY_RESPONSE_BYTES) return json(502, 'node_response_too_large');

  const headers = new Headers({ 'cache-control': 'no-store' });
  for (const name of ['content-type', 'grpc-status', 'grpc-message', 'grpc-status-details-bin']) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(answer, { status: upstream.status, headers });
}
