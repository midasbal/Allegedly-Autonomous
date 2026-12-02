import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { createWalletClient, http, publicActions } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { x402Facilitator } from '@x402/core/facilitator';
import { toFacilitatorEvmSigner } from '@x402/evm';
import { registerExactEvmScheme } from '@x402/evm/exact/facilitator';
import { KeyedTokenBuckets, type BucketOptions } from '@allegedly-autonomous/gate';
import { NETWORK } from './config.js';
import type { Logger } from './log.js';

/**
 * Adds one payment scheme to a facilitator. The service takes a list of these, so another rail (for example a
 * Concordium exact scheme) is added later by appending a registration, with no change to the service itself.
 */
export type SchemeRegistration = (facilitator: x402Facilitator) => void;

/** The exact EVM scheme on Base Sepolia, using the official @x402/evm facilitator. The account pays the gas. */
export function evmExactRegistration(options: {
  account: PrivateKeyAccount;
  rpcUrl: string;
}): SchemeRegistration {
  const client = createWalletClient({
    account: options.account,
    chain: baseSepolia,
    transport: http(options.rpcUrl),
  }).extend(publicActions);
  const signer = toFacilitatorEvmSigner({
    address: options.account.address,
    readContract: (args) => client.readContract({ ...args, args: args.args ?? [] } as never),
    verifyTypedData: (args) => client.verifyTypedData(args as never),
    writeContract: (args) => client.writeContract({ ...args, args: args.args ?? [] } as never),
    sendTransaction: (args) => client.sendTransaction({ to: args.to, data: args.data }),
    waitForTransactionReceipt: (args) => client.waitForTransactionReceipt(args),
    getCode: (args) => client.getCode(args),
  });
  return (facilitator) => void registerExactEvmScheme(facilitator, { signer, networks: NETWORK });
}

/** Builds the official x402 facilitator with the given schemes registered. */
export function buildFacilitator(registrations: SchemeRegistration[]): x402Facilitator {
  const facilitator = new x402Facilitator();
  for (const register of registrations) register(facilitator);
  return facilitator;
}

/** The part of x402Facilitator the service uses. */
export interface FacilitatorLike {
  getSupported(): unknown;
  verify(paymentPayload: never, paymentRequirements: never): Promise<unknown>;
  settle(paymentPayload: never, paymentRequirements: never): Promise<unknown>;
}

export interface FacilitatorServiceOptions {
  facilitator: FacilitatorLike;
  log: Logger;
  /** Networks this service takes payments for. Anything else is refused before the facilitator sees it. */
  networks?: string[];
  /** If set, /verify, /settle and /supported need `Authorization: Bearer <token>`. */
  authToken?: string;
  /** If set, only payments to these addresses are verified or settled, so the gas account serves one seller. */
  payToAllow?: string[];
  /** The largest amount, in atomic units, that one payment may carry. Default 100000 (0.1 USDC). */
  maxAmount?: bigint;
  limits?: { verify: BucketOptions; settle: BucketOptions };
  now?: () => number;
  /** The caller's address, for throttling. Absent in tests, where every caller is 'unknown'. */
  remoteAddress?: (c: Context) => string | undefined;
}

const MAX_BODY_BYTES = 65_536;
const MAX_QUEUED_SETTLES = 32;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DEFAULT_LIMITS = {
  verify: { capacity: 30, refillPerSecond: 1, maxKeys: 10_000 },
  settle: { capacity: 5, refillPerSecond: 0.2, maxKeys: 10_000 },
};

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The facilitator service: GET /supported, POST /verify, POST /settle, the same wire format as the public
 * x402.org facilitator. Verification and settlement are done by the official x402 facilitator and its exact EVM
 * scheme. This layer only hardens the edge: it decides who may call it, what it will accept, and how many at once.
 * Settlements run one at a time, because they share one account and one transaction counter.
 */
export function createFacilitatorApp(options: FacilitatorServiceOptions): Hono {
  const { facilitator, log } = options;
  const now = options.now ?? Date.now;
  const networks = new Set(options.networks ?? [NETWORK]);
  const payTo =
    options.payToAllow === undefined ? undefined : new Set(options.payToAllow.map((a) => a.toLowerCase()));
  const maxAmount = options.maxAmount ?? 100_000n;
  const limits = options.limits ?? DEFAULT_LIMITS;
  const verifyBuckets = new KeyedTokenBuckets(limits.verify, now);
  const settleBuckets = new KeyedTokenBuckets(limits.settle, now);
  const expected = options.authToken === undefined ? undefined : digest(options.authToken);
  let queued = 0;
  let tail: Promise<unknown> = Promise.resolve();
  const app = new Hono();

  app.use('*', async (c, next) => {
    const started = performance.now();
    await next();
    log('info', 'request', {
      method: c.req.method,
      path: c.req.path.slice(0, 40),
      status: c.res.status,
      ms: Math.round((performance.now() - started) * 10) / 10,
    });
  });
  app.use('*', secureHeaders());
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.use(
    '*',
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'body_too_large' }, 413) }),
  );

  // each path takes one method
  app.use('*', async (c, next) => {
    const wanted = c.req.path === '/verify' || c.req.path === '/settle' ? 'POST' : 'GET';
    const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
    if (method !== wanted) return c.json({ error: 'method_not_allowed' }, 405, { Allow: wanted });
    return next();
  });

  app.get('/health', (c) => c.json({ ok: true }));

  // everything below needs the token, when one is configured
  app.use('*', async (c, next) => {
    if (c.req.path === '/health') return next();
    if (expected !== undefined) {
      const given = /^Bearer (.{1,300})$/.exec(c.req.header('authorization') ?? '')?.[1];
      if (given === undefined || !timingSafeEqual(digest(given), expected))
        return c.json({ error: 'unauthorized' }, 401);
    }
    return next();
  });

  const client = (c: Context): string => options.remoteAddress?.(c) ?? 'unknown';

  /** Reads and checks a verify or settle request. Returns the two objects the facilitator needs, or a refusal. */
  const readRequest = async (c: Context): Promise<{ payload: never; requirements: never } | Response> => {
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'content_type_must_be_json' }, 415);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'bad_json' }, 400);
    }
    if (!isRecord(body) || !isRecord(body['paymentPayload']) || !isRecord(body['paymentRequirements'])) {
      return c.json({ error: 'bad_request' }, 400);
    }
    const req = body['paymentRequirements'];
    const amount = req['amount'];
    const recipient = req['payTo'];
    if (typeof req['network'] !== 'string' || !networks.has(req['network']))
      return c.json({ error: 'network_not_served' }, 400);
    if (typeof amount !== 'string' || !/^(0|[1-9][0-9]{0,30})$/.test(amount) || BigInt(amount) > maxAmount) {
      return c.json({ error: 'amount_not_served' }, 400);
    }
    if (typeof recipient !== 'string' || !ADDRESS.test(recipient))
      return c.json({ error: 'bad_request' }, 400);
    if (payTo !== undefined && !payTo.has(recipient.toLowerCase()))
      return c.json({ error: 'recipient_not_served' }, 403);
    return { payload: body['paymentPayload'] as never, requirements: req as never };
  };

  const throttled = (c: Context, buckets: KeyedTokenBuckets): Response | null => {
    const taken = buckets.take(client(c));
    return taken.ok
      ? null
      : c.json({ error: 'throttled' }, 429, { 'Retry-After': String(taken.retryAfterSeconds) });
  };

  // The official scheme registers every network it knows, mainnets included. This service serves only the networks
  // it was given, so that is all it advertises.
  app.get('/supported', (c) => {
    const supported = facilitator.getSupported();
    const kinds = isRecord(supported) && Array.isArray(supported['kinds']) ? supported['kinds'] : [];
    return c.json({
      ...(isRecord(supported) ? supported : {}),
      kinds: kinds.filter(
        (k: unknown) =>
          isRecord(k) &&
          k['x402Version'] === 2 &&
          typeof k['network'] === 'string' &&
          networks.has(k['network']),
      ),
    });
  });

  app.post('/verify', async (c) => {
    const blocked = throttled(c, verifyBuckets);
    if (blocked) return blocked;
    const parsed = await readRequest(c);
    if (parsed instanceof Response) return parsed;
    const started = performance.now();
    try {
      const result = await facilitator.verify(parsed.payload, parsed.requirements);
      const valid = isRecord(result) && result['isValid'] === true;
      log('info', 'verify', { ok: valid, ms: Math.round((performance.now() - started) * 10) / 10 });
      return c.json(result);
    } catch (error) {
      return failure(c, 'verify', error);
    }
  });

  app.post('/settle', async (c) => {
    const blocked = throttled(c, settleBuckets);
    if (blocked) return blocked;
    const parsed = await readRequest(c);
    if (parsed instanceof Response) return parsed;
    if (queued >= MAX_QUEUED_SETTLES) return c.json({ error: 'busy' }, 503, { 'Retry-After': '5' });
    queued += 1;
    const started = performance.now();
    const run = tail.then(() => facilitator.settle(parsed.payload, parsed.requirements));
    tail = run.catch(() => undefined);
    try {
      const result = await run;
      const record = isRecord(result) ? result : {};
      log('info', 'settle', {
        ok: record['success'] === true,
        ms: Math.round((performance.now() - started) * 10) / 10,
        reason: typeof record['errorReason'] === 'string' ? record['errorReason'] : undefined,
        transaction:
          typeof record['transaction'] === 'string' ? record['transaction'].slice(0, 66) : undefined,
      });
      return c.json(result);
    } catch (error) {
      return failure(c, 'settle', error);
    } finally {
      queued -= 1;
    }
  });

  /** An unexpected error is logged by kind, and the caller gets nothing but a code. */
  const failure = (c: Context, what: string, error: unknown): Response => {
    log('error', what, {
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message.slice(0, 160) : '',
    });
    return c.json({ error: 'internal_error' }, 500);
  };

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((error, c) => failure(c, 'unhandled', error));
  return app;
}
