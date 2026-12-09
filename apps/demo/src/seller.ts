import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import {
  HTTPFacilitatorClient,
  x402HTTPResourceServer,
  x402ResourceServer,
  type RoutesConfig,
} from '@x402/core/server';
import { ExactConcordiumScheme } from '@x402/concordium/exact/server';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { paymentMiddlewareFromHTTPServer } from '@x402/hono';
import {
  MAX_PRESENTATION_BYTES,
  looksLikePresentation,
  presentationCanonicalBytes,
  presentationSha256,
  type AccountabilityAdvert,
} from '@allegedly-autonomous/core';
import {
  AttestationStoreFull,
  KeyedTokenBuckets,
  type AttestationStore,
  RECEIPT_HEADER,
  accountabilityDeclaration,
  accountabilityExtension,
  isPublishable,
  runInScope,
  type AccountabilityGate,
  type ReceiptLog,
  type ReceiptStore,
  type RequestScope,
  type StoredReceipt,
} from '@allegedly-autonomous/gate';
import { readJsonLinesFile } from '@allegedly-autonomous/core/node';
import { NETWORK, type SellerCcdConfig } from './config.js';
import type { Logger } from './log.js';
import { trackReadiness, type BackoffOptions } from './readiness.js';

export interface SellerOptions {
  gate: AccountabilityGate;
  store: ReceiptStore;
  /** Where the money goes. Any EVM address; the seller never needs its key. */
  payTo: string;
  /**
   * The native Concordium rail, beside the EVM one: the account that is paid, and what one call costs in each asset taken
   * (`CCD`, or a protocol-level token such as EUDemo). Absent: EVM payments only.
   */
  ccd?: SellerCcdConfig;
  facilitatorUrl: string;
  /** A bearer token the facilitator wants, if it wants one. Sent to the facilitator only. */
  facilitatorToken?: string;
  corsOrigins: string[];
  trustProxyHops: number;
  log: Logger;
  /** How the seller retries reading the facilitator's supported list until it works. Defaults: 0.5 s growing to 15 s. */
  facilitatorBackoff?: BackoffOptions;
  /** Stops the background retrying when aborted. */
  stopSignal?: AbortSignal;
  /**
   * Reads what the first paid request will read, so that request is not a cold read. The seller starts it at once and
   * reports ready only after it has finished, failed or run for warmupTimeoutMs (default 20 s).
   */
  warmup?: () => Promise<unknown>;
  warmupTimeoutMs?: number;
  /** The paid routes and their prices. Default: PAID_ROUTES. */
  paidRoutes?: Record<string, { price: string; description: string }>;
  /**
   * What the seller advertises about its gate, as the x402 v2 extension "allegedly-autonomous" in PaymentRequired. Absent
   * means no extension: the seller works with every agent exactly as before. The extension only informs; it never changes
   * a payee, an amount, a scheme or a network.
   */
  advertise?: AccountabilityAdvert;
  /**
   * The seller's receipt log and its anchors file. When present, the seller publishes `GET /receipt-log` (the entries: ids and
   * hashes, never a receipt body, so it is safe to publish at any time) and `GET /receipt-log/anchors`.
   */
  receiptLog?: { log: ReceiptLog; anchorsFile: string };
  /**
   * Where owner attestation uploads are kept. When present, the seller takes `POST /attestations/<agent token>` (a JSON
   * presentation, at most 32 KB) and returns its SHA-256; the gate looks presentations up here by the hash a payment names.
   * It needs `attestationAnchor`.
   */
  attestations?: AttestationStore;
  /**
   * The hash the agent's owner anchored at aa/attestation on that token, read at a finalized block now, or null when there is
   * none. An upload is kept only if its canonical hash is this one. A function that throws makes the upload answer 503.
   */
  attestationAnchor?: (token: string) => Promise<string | null>;
  /** Milliseconds since the epoch. Injected for tests. */
  now?: () => number;
  /** Looks up the caller's address when the app is run behind a Node server. Absent in tests. */
  remoteAddress?: (c: Context) => string | undefined;
}

const MAX_PAYMENT_HEADER_CHARS = 16_384;
const MAX_BODY_BYTES = 1024;
/** Where an agent uploads an owner attestation. Fixed, so the agent needs no more than the seller's origin. */
export const UPLOAD_PATH = '/attestations';
const RECEIPT_ID = /^[0-9a-f]{64}$/;
const TOKEN_ID = /^[0-9a-f]{16}$/;
const IPISH = /^[0-9a-fA-F:.]{2,45}$/;

/** The paid routes. Prices are in dollars and are small on purpose: this is testnet money. */
export const PAID_ROUTES = {
  'GET /api/ping': { price: '$0.001', description: 'A cheap paid call, for trying the flow.' },
  'GET /api/report': { price: '$0.002', description: 'A slightly larger paid response.' },
} as const;

/**
 * The key a client is throttled under. An IPv4 address stands for itself. An IPv6 address stands for its /64, since
 * one subscriber holds a whole /64 and could otherwise get a fresh allowance with every request.
 */
export function clientKey(address: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped?.[1] !== undefined) return mapped[1];
  if (!address.includes(':')) return address;
  const [head = '', tail] = address.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  const prefix = groups.slice(0, 4).map((g) => (g === '' ? '0' : g.toLowerCase().replace(/^0+(?=.)/, '')));
  return prefix.length === 4 ? `${prefix.join(':')}::/64` : address;
}

/** An opaque paging cursor: the receipt id, encrypted and authenticated with a key that only this process holds. */
export function sealCursor(key: Buffer, id: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(id, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

/** Returns the receipt id inside a cursor, or null if it is not a cursor this process made. */
export function openCursor(key: Buffer, cursor: string): string | null {
  try {
    const raw = Buffer.from(cursor, 'base64url');
    if (raw.length !== 12 + 16 + 64) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const id = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    return RECEIPT_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

function summary(stored: StoredReceipt) {
  const { receipt } = stored;
  const body = receipt.body;
  // The store holds receipts of both versions: v2 names the payer and the selected match differently from v1.
  const payer = receipt.v === '2' ? receipt.body.payer?.address : receipt.body.recovered?.address;
  // (a native payment binds no key: it has no key owner, and the summary says null)
  const keyOwner =
    receipt.v === '2' ? receipt.body.decoded?.selected?.keyOwner : receipt.body.decoded?.keyOwner;
  return {
    id: receipt.id,
    version: receipt.v,
    recordedAtUnix: stored.recordedAtUnix,
    verdict: body.verdict,
    phase: body.settle?.mode === undefined ? 'verify' : 'settle',
    payer: payer ?? null,
    keyOwner: keyOwner ?? null,
    matchedNamespace: receipt.v === '2' ? receipt.body.binding.matched : null,
    block: body.chain?.block.height ?? null,
    settled: receipt.settlement !== undefined,
    transaction: receipt.settlement?.transactionHash ?? null,
  };
}

/** Builds the seller: paid routes behind the gate, plus read-only receipt endpoints. */
export function createSeller(options: SellerOptions): Hono {
  const { gate, store, log } = options;
  // keeping uploads without checking them against the chain is not a mode this seller has
  if (options.attestations !== undefined && options.attestationAnchor === undefined)
    throw new Error(
      'a seller that keeps attestation uploads needs attestationAnchor, to check them against the chain',
    );
  const now = options.now ?? Date.now;
  const app = new Hono();
  const reads = new KeyedTokenBuckets({ capacity: 60, refillPerSecond: 1, maxKeys: 10_000 }, now);
  const allowedOrigins = new Set(options.corsOrigins);

  // A key only this process knows, so a paging cursor cannot be forged or read.
  const cursorKey = randomBytes(32);

  const clientOf = (c: Context): string => {
    if (options.trustProxyHops > 0) {
      const hops = (c.req.header('x-forwarded-for') ?? '').split(',').map((s) => s.trim());
      const candidate = hops[hops.length - options.trustProxyHops];
      if (candidate !== undefined && IPISH.test(candidate)) return clientKey(candidate);
    }
    const remote = options.remoteAddress?.(c);
    return remote === undefined ? 'unknown' : clientKey(remote);
  };

  // 1. a request id, and one structured line per request. Paths only: no query strings, no headers.
  app.use('*', async (c, next) => {
    const started = performance.now();
    const id = crypto.randomUUID();
    await next();
    c.header('X-Request-Id', id);
    log('info', 'request', {
      id,
      method: c.req.method,
      // A receipt id is a capability, so it is kept out of the log: the path is logged as a pattern, the id as a prefix.
      path: c.req.path.replace(/\/receipts\/[^/]+/, '/receipts/:id').slice(0, 120),
      status: c.res.status,
      ms: Math.round((performance.now() - started) * 10) / 10,
      receiptId: c.res.headers.get(RECEIPT_HEADER)?.slice(0, 16) ?? undefined,
    });
  });

  // 2. fixed, boring responses: only GET, no bodies, no caching, hardened headers
  app.use('*', secureHeaders());
  // the one POST this seller takes is an owner attestation upload, and only when the seller keeps attestations
  const isUpload = (c: Context): boolean =>
    options.attestations !== undefined && c.req.method === 'POST' && c.req.path.startsWith(`${UPLOAD_PATH}/`);
  app.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.method !== 'OPTIONS' && !isUpload(c)) {
      return c.json({ error: 'method_not_allowed' }, 405, { Allow: 'GET, HEAD, OPTIONS' });
    }
    c.header('Cache-Control', 'no-store');
    await next();
  });
  const smallBodies = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'body_too_large' }, 413),
  });
  const uploadBodies = bodyLimit({
    maxSize: MAX_PRESENTATION_BYTES,
    onError: (c) => c.json({ error: 'body_too_large' }, 413),
  });
  app.use('*', (c, next) => (isUpload(c) ? uploadBodies(c, next) : smallBodies(c, next)));

  // 3. CORS: only the configured origins, and only for reading
  if (allowedOrigins.size > 0) {
    app.use(
      '*',
      cors({
        origin: (origin) => (allowedOrigins.has(origin) ? origin : null),
        allowMethods: ['GET', 'HEAD', 'OPTIONS'],
        allowHeaders: ['PAYMENT-SIGNATURE', 'X-PAYMENT', 'Content-Type'],
        exposeHeaders: [
          RECEIPT_HEADER,
          'PAYMENT-REQUIRED',
          'PAYMENT-RESPONSE',
          'Retry-After',
          'X-Request-Id',
        ],
        maxAge: 600,
      }),
    );
  }

  // 4. the gate's request scope: client throttling, and the receipt id header on every gated response
  app.use('/api/*', async (c, next) => {
    const payment = c.req.header('payment-signature') ?? c.req.header('x-payment');
    if (payment !== undefined && payment.length > MAX_PAYMENT_HEADER_CHARS) {
      return c.json({ error: 'payment_header_too_large' }, 431);
    }
    const scope: RequestScope = { client: clientOf(c) };
    if (payment !== undefined) {
      scope.clientAdmitted = true;
      const taken = gate.admitClient(scope.client!);
      if (!taken.ok) {
        log('warn', 'throttled', { detail: 'client' });
        return c.json({ error: 'throttled', detail: 'client' }, 429, {
          'Retry-After': String(taken.retryAfterSeconds),
        });
      }
    }
    await runInScope(scope, () => next());
    if (scope.throttle !== undefined) {
      c.res = new Response(JSON.stringify({ error: 'throttled', detail: scope.throttle.detail }), {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'retry-after': String(scope.throttle.retryAfterSeconds),
        },
      });
    }
    if (scope.receiptId !== undefined) c.header(RECEIPT_HEADER, scope.receiptId);
  });

  // 5. x402: the facilitator checks and settles the payment, and the gate decides who may pay
  const server = new x402ResourceServer(
    new HTTPFacilitatorClient({
      url: options.facilitatorUrl,
      ...(options.facilitatorToken !== undefined
        ? {
            createAuthHeaders: async () => {
              const headers = { Authorization: `Bearer ${options.facilitatorToken}` };
              return { verify: headers, settle: headers, supported: headers };
            },
          }
        : {}),
    }),
  ).register(NETWORK, new ExactEvmScheme());
  // The native Concordium rail sits beside the EVM one in the same resource server: its scheme is registered for its own
  // network, and a paid route lists both. The requirements the native entry carries (the facilitator's fee payer, in `extra`)
  // are filled in from the facilitator's supported list, as for the EVM entry.
  const ccd = options.ccd;
  if (ccd !== undefined) server.register(ccd.network as `${string}:${string}`, new ExactConcordiumScheme());
  gate.attach(server);
  if (options.advertise !== undefined) server.registerExtension(accountabilityExtension());
  const routes: RoutesConfig = {};
  for (const [route, spec] of Object.entries(options.paidRoutes ?? PAID_ROUTES)) {
    const evmEntry = { scheme: 'exact', price: spec.price, network: NETWORK, payTo: options.payTo } as const;
    routes[route] = {
      accepts:
        ccd === undefined
          ? evmEntry
          : [
              evmEntry,
              ...ccd.offers.map((offer) => ({
                scheme: 'exact',
                price: { amount: offer.amount, asset: offer.asset },
                network: ccd.network as `${string}:${string}`,
                payTo: ccd.payTo,
                maxTimeoutSeconds: ccd.maxTimeoutSeconds,
              })),
            ],
      description: spec.description,
      mimeType: 'application/json',
      ...(options.advertise !== undefined
        ? { extensions: accountabilityDeclaration(options.advertise) }
        : {}),
    };
  }
  // The seller does not depend on the facilitator starting first. Its supported list is read in the background, with
  // a bounded backoff, and until that has worked every paid route answers 503 with a clear code.
  const httpServer = new x402HTTPResourceServer(server, routes);

  // The chain reader is warmed at the same time, and the seller is not ready until that has finished (or has failed or
  // timed out, which is logged and does not block: a cold first read is slow, never wrong, and the gate fails closed
  // on its own reads). This way the first paid request does not pay for the schema fetches and the first reads.
  let warmState: 'skipped' | 'running' | 'done' | 'failed' =
    options.warmup === undefined ? 'skipped' : 'running';
  const warmed: Promise<void> =
    options.warmup === undefined
      ? Promise.resolve()
      : (async () => {
          const started = performance.now();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              options.warmup!(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('timeout')), options.warmupTimeoutMs ?? 20_000);
              }),
            ]);
            warmState = 'done';
            log('info', 'warmup', { ms: Math.round(performance.now() - started) });
          } catch (error) {
            warmState = 'failed';
            log('warn', 'warmup', {
              failed: true,
              reason: error instanceof Error && error.message === 'timeout' ? 'timeout' : 'chain_read',
              ms: Math.round(performance.now() - started),
            });
          } finally {
            if (timer !== undefined) clearTimeout(timer);
          }
        })();

  const readiness = trackReadiness({
    initialize: async () => {
      await Promise.all([httpServer.initialize(), warmed]);
    },
    log,
    ...(options.facilitatorBackoff !== undefined ? { backoff: options.facilitatorBackoff } : {}),
    ...(options.stopSignal !== undefined ? { signal: options.stopSignal } : {}),
  });
  app.use('/api/*', async (c, next) => {
    if (readiness.isReady()) return next();
    readiness.nudge();
    return c.json({ error: 'facilitator_unavailable' }, 503, { 'Retry-After': '5' });
  });
  app.use('*', paymentMiddlewareFromHTTPServer(httpServer, undefined, undefined, false));

  // Paid handlers. A handler is served only for a route that is configured as paid: the payment middleware guards the routes it is
  // given and lets every other path through, so a handler for a route that is not among them would answer anyone, unpaid. The
  // public service configures `GET /api/ping` only, and so serves no `/api/report`.
  const paid = options.paidRoutes ?? PAID_ROUTES;
  if ('GET /api/ping' in paid)
    app.get('/api/ping', (c) => c.json({ pong: true, at: new Date(now()).toISOString() }));
  if ('GET /api/report' in paid)
    app.get('/api/report', (c) =>
      c.json({
        report: 'All systems nominal.',
        generatedAt: new Date(now()).toISOString(),
        items: [1, 2, 3],
      }),
    );

  // free handlers
  app.get('/health', (c) =>
    c.json({
      ok: true,
      facilitatorReady: readiness.isReady(),
      warmup: warmState,
      // a full attestation store refuses new uploads (it never drops one), so an operator needs to see it here
      ...(options.attestations ? { attestations: options.attestations.stats() } : {}),
    }),
  );

  const readGuard = (c: Context): Response | null => {
    const taken = reads.take(clientOf(c));
    return taken.ok
      ? null
      : c.json({ error: 'throttled', detail: 'client' }, 429, {
          'Retry-After': String(taken.retryAfterSeconds),
        });
  };

  // The list shows only receipts that are safe to publish (see isPublishable). A receipt by id is a capability:
  // the id is 256 bits and is handed only to the payer.
  app.get('/receipts', async (c) => {
    const blocked = readGuard(c);
    if (blocked) return blocked;
    const limit = Math.max(1, Math.min(50, Number(c.req.query('limit') ?? '20') || 20));
    const rawCursor = c.req.query('before');
    const before = rawCursor === undefined ? undefined : openCursor(cursorKey, rawCursor);
    if (before === null) return c.json({ error: 'bad_cursor' }, 400);
    const nowUnix = Math.floor(now() / 1000);
    const out: ReturnType<typeof summary>[] = [];
    let cursor = before;
    let exhausted = false;
    for (let page = 0; page < 5 && out.length < limit && !exhausted; page++) {
      const batch = await store.list({ limit: 100, ...(cursor !== undefined ? { before: cursor } : {}) });
      exhausted = batch.length < 100;
      for (const stored of batch) {
        if (out.length >= limit) {
          exhausted = false;
          break;
        }
        cursor = stored.receipt.id;
        if (isPublishable(stored.receipt, nowUnix)) out.push(summary(stored));
      }
    }
    // `next` is where to continue from, or null when there is nothing older. It is opaque on purpose: it stands for
    // the id of the last receipt looked at, which may be one that is not yet safe to publish.
    return c.json({
      receipts: out,
      next: exhausted || cursor === undefined ? null : sealCursor(cursorKey, cursor),
    });
  });

  // The receipt log: ids and hashes only. A page of entries from a seq, and the anchors that commit to the head.
  if (options.receiptLog !== undefined) {
    const { log: receiptLog, anchorsFile } = options.receiptLog;
    app.get('/receipt-log', (c) => {
      const blocked = readGuard(c);
      if (blocked) return blocked;
      const fromText = c.req.query('from') ?? '1';
      if (!/^[1-9][0-9]{0,15}$/.test(fromText)) return c.json({ error: 'bad_from' }, 400);
      const limit = Math.max(1, Math.min(500, Number(c.req.query('limit') ?? '100') || 100));
      const from = Number(fromText);
      return c.json({
        head: receiptLog.head(),
        from: String(from),
        entries: receiptLog.entries().slice(from - 1, from - 1 + limit),
      });
    });
    app.get('/receipt-log/anchors', async (c) => {
      const blocked = readGuard(c);
      if (blocked) return blocked;
      return c.json({ anchors: (await readJsonLinesFile(anchorsFile)) ?? [] });
    });
  }

  app.get('/receipts/:id', async (c) => {
    const blocked = readGuard(c);
    if (blocked) return blocked;
    const id = c.req.param('id');
    if (!RECEIPT_ID.test(id)) return c.json({ error: 'bad_id' }, 400);
    const stored = await store.get(id);
    if (stored === undefined) return c.json({ error: 'not_found' }, 404);
    return c.json(stored.receipt);
  });

  // An owner attestation upload: POST /attestations/<agent token>. The agent sends its presentation here BEFORE it pays and the
  // payment names it by hash. It is kept only if the SHA-256 of its canonical bytes is the hash the agent's OWNER anchored at
  // aa/attestation on that token, read at a finalized block now, so a stranger cannot fill the store with presentations
  // nobody anchored, and a presentation cannot be stored for the wrong agent. Anything else is refused and nothing is kept.
  // Every request costs a chain read, so there are two allowances: one per client, and one for all clients together.
  const uploads = new KeyedTokenBuckets({ capacity: 6, refillPerSecond: 0.1, maxKeys: 10_000 }, now);
  const uploadsAll = new KeyedTokenBuckets({ capacity: 60, refillPerSecond: 2, maxKeys: 1 }, now);
  app.post(`${UPLOAD_PATH}/:token`, async (c) => {
    const keep = options.attestations!;
    const lookup = options.attestationAnchor!;
    const taken = uploads.take(clientOf(c));
    if (!taken.ok)
      return c.json({ error: 'throttled', detail: 'client' }, 429, {
        'Retry-After': String(taken.retryAfterSeconds),
      });
    const all = uploadsAll.take('all');
    if (!all.ok)
      return c.json({ error: 'throttled', detail: 'capacity' }, 429, {
        'Retry-After': String(all.retryAfterSeconds),
      });
    const token = c.req.param('token');
    if (!TOKEN_ID.test(token)) return c.json({ error: 'bad_token' }, 400);
    let presentation: unknown;
    try {
      presentation = JSON.parse(await c.req.text());
    } catch {
      return c.json({ error: 'not_json' }, 400);
    }
    if (!looksLikePresentation(presentation)) return c.json({ error: 'not_a_presentation' }, 400);
    let sha: string;
    try {
      // the canonical form is what is hashed, and what must fit: a presentation that cannot be canonicalized is refused
      const bytes = presentationCanonicalBytes(presentation);
      if (bytes.length > MAX_PRESENTATION_BYTES) return c.json({ error: 'body_too_large' }, 413);
      sha = presentationSha256(presentation);
    } catch {
      return c.json({ error: 'not_a_presentation' }, 400);
    }
    let anchored: string | null;
    try {
      anchored = await lookup(token);
    } catch {
      return c.json({ error: 'chain_unavailable' }, 503, { 'Retry-After': '5' });
    }
    if (anchored === null) return c.json({ error: 'no_anchor' }, 404);
    if (anchored !== sha) return c.json({ error: 'anchor_mismatch' }, 403);
    try {
      await keep.put(presentation);
    } catch (error) {
      if (error instanceof AttestationStoreFull) {
        // never evicted to make room: an operator has to look at this
        log('warn', 'attestation_store_full', { ...error.stats });
        return c.json({ error: 'store_full' }, 507);
      }
      throw error;
    }
    return c.json({ sha256: sha }, 201);
  });

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((error, c) => {
    // Log the kind of error and a short message. Never the stack, never anything from the request.
    log('error', 'unhandled', { name: error.name, message: error.message.slice(0, 160) });
    return c.json({ error: 'internal_error' }, 500);
  });
  return app;
}
