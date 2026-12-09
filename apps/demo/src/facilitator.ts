import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { createWalletClient, http, publicActions } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { x402Facilitator } from '@x402/core/facilitator';
import { MAX_EXPIRY_OFFSET_SECONDS, toConcordiumFacilitatorSigner } from '@x402/concordium';
import { ExactConcordiumScheme } from '@x402/concordium/exact/facilitator';
import { toFacilitatorEvmSigner } from '@x402/evm';
import { registerExactEvmScheme } from '@x402/evm/exact/facilitator';
import { KeyedTokenBuckets, type BucketOptions } from '@allegedly-autonomous/gate';
import { NETWORK } from './config.js';
import type { Logger } from './log.js';
import type { BudgetLike } from './public/budget.js';
import type { SponsorBudget } from './sponsor-budget.js';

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

/**
 * The native Concordium exact scheme, from @x402/concordium: the payer signs a sponsored transaction and this facilitator,
 * with the sponsor account as its signer, verifies it, adds its sponsor signature, submits it and waits for finalization.
 * The sponsor pays the fee in CCD. The package's scheme has no recipient allow-list, amount cap or fee budget of its own:
 * those are this service's edge (see `ccd` in FacilitatorServiceOptions).
 */
export function ccdExactRegistration(options: {
  /** CAIP-2 network, e.g. ccd:4221332d34e1694168c2a0c0b3fd0f27 (testnet). */
  network: string;
  sponsorAddress: string;
  /** The sponsor's signing key as hex. Read from a file by the caller, never logged. */
  sponsorKeyHex: string;
  host: string;
  port: number;
  useTls: boolean;
  finalizationTimeoutMs?: number;
}): SchemeRegistration {
  const signer = toConcordiumFacilitatorSigner(options.sponsorAddress, options.sponsorKeyHex, {
    host: options.host,
    port: options.port,
    useTls: options.useTls,
    network: options.network as never,
  });
  return (facilitator) =>
    void facilitator.register(
      options.network as never,
      new ExactConcordiumScheme({
        signer,
        requireFinalization: true,
        finalizationTimeoutMs: options.finalizationTimeoutMs ?? 60_000,
        maxExpiryOffsetSeconds: MAX_EXPIRY_OFFSET_SECONDS,
      }),
    );
}

/** Builds the official x402 facilitator with the given schemes registered. */
/**
 * The fee a FINALIZED settlement cost the sponsor, in microCCD, read from the node, or null when it cannot be read: the node does
 * not know the transaction, or has it only in a block that is not final, or has no cost for it. A reader that throws is left to
 * the caller (the settlement keeps the reservation at its worst case then). A cost from a block that is not final is not taken:
 * the block could be dropped and the transaction run again, and the reservation stays at its worst case, as it did before the
 * reader reported such a transaction instead of failing.
 */
export async function sponsorFeeOf(
  reader: { transactionByHash?(hash: string): Promise<{ finalized: boolean; cost: string | null } | null> },
  hash: string,
): Promise<bigint | null> {
  if (reader.transactionByHash === undefined) return null;
  const found = await reader.transactionByHash(hash);
  return found === null || !found.finalized || found.cost === null ? null : BigInt(found.cost);
}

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
  /**
   * The native Concordium rail's edge. A payment on this network is served only to the listed recipients (compared exactly:
   * a base58 address is case sensitive), only up to the cap, and only while the sponsor's fee budget allows another
   * settlement. Without it, no ccd network is served.
   */
  ccd?: {
    network: string;
    /** The only recipients served, as base58 addresses. */
    payToAllow: string[];
    /** The most one payment may carry, in the atomic units of its asset (microCCD, or the token's own). */
    maxAmount: bigint;
    sponsor: SponsorBudget | BudgetLike;
    /**
     * The most one settlement of this asset can cost the sponsor, in microCCD, derived from the energy cap the gate enforces
     * and the price of energy on chain (`worstCaseFeeMicroCcd`). It rejects when the price cannot be read, and then nothing is
     * submitted.
     */
    worstCaseFee: (asset: string) => Promise<bigint>;
    /** The fee a finalized settlement cost the sponsor, in microCCD, or null when it cannot be read. */
    feeOf: (transactionHash: string) => Promise<bigint | null>;
  };
  /**
   * A gas budget for the EVM rail (the public service sets one; without it the rail is as before). The worst case of one
   * settlement, in wei, is reserved before the facilitator submits, and the real cost (gas used times the price paid) replaces it
   * when it can be read, or stays as spent when it cannot. A payment is not verified once the budget could not pay for settling it.
   */
  evm?: {
    budget: BudgetLike;
    /** The most one settlement can cost the gas account, in wei. */
    worstCase: bigint;
    /** What a settled transaction cost the gas account, in wei, or null when it cannot be read. */
    feeOf: (transactionHash: string) => Promise<bigint | null>;
  };
  limits?: { verify: BucketOptions; settle: BucketOptions };
  now?: () => number;
  /** The caller's address, for throttling. Absent in tests, where every caller is 'unknown'. */
  remoteAddress?: (c: Context) => string | undefined;
}

const MAX_BODY_BYTES = 65_536;
const MAX_QUEUED_SETTLES = 32;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const CCD_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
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
  const ccd = options.ccd;
  const networks = new Set([...(options.networks ?? [NETWORK]), ...(ccd === undefined ? [] : [ccd.network])]);
  const ccdRecipients = ccd === undefined ? undefined : new Set(ccd.payToAllow);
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
    if (ccd !== undefined && req['network'] === ccd.network) {
      // the native rail: its own cap and its own allow-list, a base58 recipient compared exactly
      if (
        typeof amount !== 'string' ||
        !/^(0|[1-9][0-9]{0,30})$/.test(amount) ||
        BigInt(amount) > ccd.maxAmount
      )
        return c.json({ error: 'amount_not_served' }, 400);
      if (typeof recipient !== 'string' || !CCD_ADDRESS.test(recipient))
        return c.json({ error: 'bad_request' }, 400);
      if (!ccdRecipients!.has(recipient)) return c.json({ error: 'recipient_not_served' }, 403);
      return { payload: body['paymentPayload'] as never, requirements: req as never };
    }
    if (typeof amount !== 'string' || !/^(0|[1-9][0-9]{0,30})$/.test(amount) || BigInt(amount) > maxAmount) {
      return c.json({ error: 'amount_not_served' }, 400);
    }
    if (typeof recipient !== 'string' || !ADDRESS.test(recipient))
      return c.json({ error: 'bad_request' }, 400);
    if (payTo !== undefined && !payTo.has(recipient.toLowerCase()))
      return c.json({ error: 'recipient_not_served' }, 403);
    return { payload: body['paymentPayload'] as never, requirements: req as never };
  };

  const assetOf = (requirements: unknown): string =>
    isRecord(requirements) && typeof requirements['asset'] === 'string' ? requirements['asset'] : '';

  const isCcd = (requirements: unknown): boolean =>
    ccd !== undefined && isRecord(requirements) && requirements['network'] === ccd.network;

  /**
   * A native settlement, inside the settle queue: the sponsor's worst-case fee is reserved first (no budget, no submission),
   * the official scheme verifies and submits, and what the settlement really cost the sponsor is read back and recorded.
   * Once a transaction hash exists the fee is spent whatever happened after, so the reservation is kept (at its real cost
   * if it can be read, at the worst case if not). A call that fails before submitting anything is only known by its error,
   * so it keeps the reservation too: the budget errs towards spending less.
   */
  const settleSponsored = async (payload: never, requirements: never): Promise<unknown> => {
    // the worst case of this settlement: the largest energy the gate lets a payment sign, plus the base cost, at the price of
    // energy on chain. If the price cannot be read the sponsor cannot size what it risks, so it submits nothing.
    let worstCase: bigint;
    try {
      worstCase = await ccd!.worstCaseFee(assetOf(requirements));
    } catch {
      log('warn', 'sponsor_fee_unknown', {});
      return { success: false, errorReason: 'sponsor_fee_unknown', transaction: '', network: ccd!.network };
    }
    const reservation = ccd!.sponsor.reserve(worstCase);
    if (reservation === null) {
      log('warn', 'sponsor_budget_exhausted', { ...ccd!.sponsor.snapshot() });
      return {
        success: false,
        errorReason: 'sponsor_budget_exhausted',
        transaction: '',
        network: ccd!.network,
      };
    }
    try {
      const result = await facilitator.settle(payload, requirements);
      const record = isRecord(result) ? result : {};
      const hash =
        typeof record['transaction'] === 'string' && /^[0-9a-f]{64}$/.test(record['transaction'])
          ? record['transaction']
          : null;
      if (hash === null) {
        reservation.release();
        return result;
      }
      let fee: bigint | null = null;
      try {
        fee = await ccd!.feeOf(hash);
      } catch {
        fee = null;
      }
      reservation.commit(fee);
      log('info', 'sponsor_fee', {
        transaction: hash,
        feeMicroCcd: fee === null ? 'unknown' : fee.toString(),
        ...ccd!.sponsor.snapshot(),
      });
      return result;
    } catch (error) {
      reservation.commit(null);
      throw error;
    }
  };

  /**
   * An EVM settlement under the gas budget: the worst case is reserved first (no budget, no submission), the official scheme
   * submits, and what the transaction really cost is read back. Once a transaction hash exists the gas is spent whatever
   * happened after, so the reservation is kept (at its real cost if it can be read, at the worst case if not).
   */
  const settleEvm = async (payload: never, requirements: never): Promise<unknown> => {
    const evm = options.evm;
    if (evm === undefined) return facilitator.settle(payload, requirements);
    const reservation = evm.budget.reserve(evm.worstCase);
    if (reservation === null) {
      log('warn', 'gas_budget_exhausted', { ...evm.budget.snapshot() });
      return {
        success: false,
        errorReason: 'gas_budget_exhausted',
        transaction: '',
        network:
          isRecord(requirements) && typeof requirements['network'] === 'string'
            ? requirements['network']
            : '',
      };
    }
    try {
      const result = await facilitator.settle(payload, requirements);
      const record = isRecord(result) ? result : {};
      const hash =
        typeof record['transaction'] === 'string' && /^0x[0-9a-fA-F]{64}$/.test(record['transaction'])
          ? record['transaction']
          : null;
      if (hash === null) {
        reservation.release();
        return result;
      }
      let fee: bigint | null = null;
      try {
        fee = await evm.feeOf(hash);
      } catch {
        fee = null;
      }
      reservation.commit(fee);
      log('info', 'gas_fee', {
        transaction: hash,
        feeWei: fee === null ? 'unknown' : fee.toString(),
        ...evm.budget.snapshot(),
      });
      return result;
    } catch (error) {
      reservation.commit(null);
      throw error;
    }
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
    // a native payment is not verified once the sponsor could not pay for its settlement
    if (isCcd(parsed.requirements)) {
      let worstCase: bigint | undefined;
      try {
        worstCase = await ccd!.worstCaseFee(assetOf(parsed.requirements));
      } catch {
        return c.json({ isValid: false, invalidReason: 'sponsor_fee_unknown' });
      }
      if (!ccd!.sponsor.available(worstCase))
        return c.json({ isValid: false, invalidReason: 'sponsor_budget_exhausted' });
    } else if (options.evm !== undefined && !options.evm.budget.available(options.evm.worstCase)) {
      return c.json({ isValid: false, invalidReason: 'gas_budget_exhausted' });
    }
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
    const run = tail.then(() =>
      isCcd(parsed.requirements)
        ? settleSponsored(parsed.payload, parsed.requirements)
        : settleEvm(parsed.payload, parsed.requirements),
    );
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
