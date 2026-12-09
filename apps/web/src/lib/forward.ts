// The website's server-side forwarding to the Railway service. The browser never talks to the service: it calls /api/aa/<path> on
// this site, and this code decides whether that call is one the app makes, adds the two things only the website may add, and
// returns what came back. Server only: AA_API_URL and AA_PROXY_SECRET are read from the environment here and nowhere else, and
// neither has a NEXT_PUBLIC_ name, so neither can reach a browser bundle (a test greps the sources for both names).

export const PROXY_HEADER = 'x-aa-proxy';
export const CLIENT_IP_HEADER = 'x-aa-client-ip';
export const MAX_REQUEST_BYTES = 16_384;
export const DEFAULT_TIMEOUT_MS = 20_000;
/** A paid call waits for the facilitator to settle on Base Sepolia, which takes longer than the rest. */
export const PAID_TIMEOUT_MS = 60_000;

interface Route {
  method: 'GET' | 'POST';
  /** The path below /api/aa, as segments. A function: the receipt id is a segment. */
  matches: (segments: readonly string[]) => boolean;
  /** The request headers of the visitor that are passed on, besides content-type and accept. */
  requestHeaders: readonly string[];
  /** The response headers that are passed back, besides content-type, cache-control and retry-after. */
  responseHeaders: readonly string[];
  timeoutMs: number;
}

const RECEIPT_ID = /^[0-9a-f]{64}$/;
const is =
  (...expected: string[]) =>
  (segments: readonly string[]) =>
    segments.length === expected.length && expected.every((s, i) => s === segments[i]);

/** The seven calls the app makes. Anything else is a 404 and the service is not contacted. */
export const ROUTES: readonly Route[] = [
  {
    method: 'GET',
    matches: is('health'),
    requestHeaders: [],
    responseHeaders: [],
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
  {
    method: 'GET',
    matches: is('sponsor', 'info'),
    requestHeaders: [],
    responseHeaders: [],
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
  {
    method: 'POST',
    matches: is('sponsor', 'challenge'),
    requestHeaders: [],
    responseHeaders: [],
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
  {
    method: 'POST',
    matches: is('sponsor', 'transaction'),
    requestHeaders: [],
    responseHeaders: [],
    timeoutMs: 30_000,
  },
  {
    method: 'POST',
    matches: is('sponsor', 'report'),
    requestHeaders: [],
    responseHeaders: [],
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
  {
    method: 'GET',
    matches: is('api', 'ping'),
    // the x402 headers: the signed payment goes in, the requirement, the settlement and the receipt id come out
    requestHeaders: ['payment-signature'],
    responseHeaders: ['payment-required', 'payment-response', 'x-allegedly-receipt'],
    timeoutMs: PAID_TIMEOUT_MS,
  },
  {
    method: 'GET',
    matches: (s) => s.length === 2 && s[0] === 'receipts' && RECEIPT_ID.test(s[1] ?? ''),
    requestHeaders: [],
    responseHeaders: ['x-allegedly-receipt'],
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
];

export type ForwardEnv = Record<string, string | undefined>;

export interface ForwardOptions {
  env: ForwardEnv;
  fetchImpl?: typeof fetch;
}

const IPISH = /^[0-9a-fA-F:.]{2,45}$/;

/**
 * The visitor's address as the platform reports it. On Vercel the platform sets these headers itself and overwrites what the
 * visitor sent, so they can be believed there and ONLY there: anywhere else (a local run, a different host) a visitor can set
 * them, so no address is forwarded and the service counts the request under its shared "unknown" key. The header the service
 * receives is always set by this code, never copied from the visitor.
 */
export function clientAddress(headers: Headers, env: ForwardEnv): string | undefined {
  if (env['VERCEL'] !== '1') return undefined;
  const candidates = [
    headers.get('x-vercel-forwarded-for'),
    headers.get('x-real-ip'),
    headers.get('x-forwarded-for')?.split(',')[0],
  ];
  for (const candidate of candidates) {
    const value = candidate?.trim();
    if (value !== undefined && IPISH.test(value)) return value;
  }
  return undefined;
}

const json = (status: number, reason: string, extra: Record<string, unknown> = {}): Response =>
  new Response(JSON.stringify({ error: 'refused', reason, ...extra }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

function backendBase(env: ForwardEnv): string | null {
  const raw = env['AA_API_URL'];
  if (raw === undefined || raw === '') return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

async function readBodyCapped(request: Request): Promise<string | 'too_large'> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) return 'too_large';
  const reader = request.body?.getReader();
  if (reader === undefined) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_REQUEST_BYTES) {
      await reader.cancel();
      return 'too_large';
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Forwards one call. `segments` are the path below /api/aa. The order is the point: the allow-list first (a call that is not on
 * it is a 404 and nothing else happens, no read of the body, no environment, no network), then the body cap, then the
 * configuration, then the service.
 */
export async function forward(
  request: Request,
  segments: readonly string[],
  options: ForwardOptions,
): Promise<Response> {
  const route = ROUTES.find((r) => r.method === request.method && r.matches(segments));
  if (route === undefined) return json(404, 'not_found');

  let body: string | undefined;
  if (route.method === 'POST') {
    const type = (request.headers.get('content-type') ?? '').toLowerCase();
    if (!type.startsWith('application/json')) return json(400, 'content_type_must_be_json');
    const read = await readBodyCapped(request);
    if (read === 'too_large') return json(413, 'body_too_large');
    body = read;
  }

  const base = backendBase(options.env);
  const secret = options.env['AA_PROXY_SECRET'];
  if (base === null || secret === undefined || secret === '') return json(503, 'not_configured');

  // Only these headers are built, from scratch. The visitor's cookies, authorization and everything else are not forwarded, and
  // a visitor's own X-AA-* headers cannot reach the service because none of the visitor's headers are copied except the named ones.
  const headers = new Headers();
  headers.set(PROXY_HEADER, secret);
  const address = clientAddress(request.headers, options.env);
  if (address !== undefined) headers.set(CLIENT_IP_HEADER, address);
  const accept = request.headers.get('accept');
  if (accept !== null) headers.set('accept', accept);
  if (route.method === 'POST') headers.set('content-type', 'application/json');
  for (const name of route.requestHeaders) {
    const value = request.headers.get(name);
    if (value !== null && value.length <= 16_384) headers.set(name, value);
  }

  const doFetch = options.fetchImpl ?? fetch;
  let upstream: Response;
  try {
    upstream = await doFetch(`${base}/${segments.join('/')}`, {
      method: route.method,
      headers,
      ...(body !== undefined ? { body } : {}),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(route.timeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return timedOut ? json(504, 'backend_timeout') : json(502, 'backend_unreachable');
  }

  const out = new Headers();
  out.set('cache-control', 'no-store');
  for (const name of ['content-type', 'retry-after', ...route.responseHeaders]) {
    const value = upstream.headers.get(name);
    if (value !== null) out.set(name, value);
  }
  return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: out });
}
