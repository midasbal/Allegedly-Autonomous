import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import {
  MAX_OWNER_EXPIRY_SECONDS,
  OWNER_CALLS,
  OWNER_METADATA_KEYS,
  checkOwnerTransaction,
  isTrustedModule,
  ownerSignableJson,
  ownerWorstCaseFeeMicroCcd,
  parseOwnerTransaction,
  verifyOwnerSenderSignature,
  type ChainReader,
  type OwnerTransactionRecord,
  type RegistryAddresses,
  type TrustedModules,
} from '@allegedly-autonomous/core';
import { KeyedTokenBuckets } from '@allegedly-autonomous/gate';
import type { Logger } from './log.js';
import type { SponsorBudget } from './sponsor-budget.js';

// The sponsor service for owner onboarding: it co-signs the owner's own contract calls, so an owner account that holds no CCD
// can bind a key, register an agent, set its wallet and anchor a mandate or an attestation. A signature of the sponsor is a
// promise to pay for what the transaction does, so the service signs exactly four calls on exactly the two trusted registries
// (see OWNER_CALLS in the core package) and nothing else, and it does so inside three bounds: a per-account and a global rate
// limit, and a fee budget whose reservation is derived from the energy the transaction is signed with and the price of energy on
// chain, never typed in. Every refusal happens before the sponsor signs anything, and nothing it logs is secret: a sender's
// address is public, and no key is ever in a request, a response or a log line.

/** What the service needs from the chain and the node. The production one is in owner-sponsor-node.ts; tests supply their own. */
export interface OwnerSponsorChain {
  reader: ChainReader;
  /** Asks the node whether the call would be accepted, run as its sender. Nothing is signed or sent. */
  simulate(tx: OwnerTransactionRecord): Promise<{ ok: boolean; detail: string }>;
  /** Adds the sponsor's signature to the transaction (as the SDK reads it back), finalizes it and submits it: the hash. */
  cosignAndSubmit(signable: Record<string, unknown>): Promise<string>;
  /** Waits for the transaction to finalize: its block, whether it succeeded, and the fee it cost the sponsor (or null). */
  waitFinalized(hash: string): Promise<{ block: string; success: boolean; feeMicroCcd: bigint | null }>;
}

export interface OwnerSponsorLimits {
  /** At most this many sponsored calls for one sender account within the window. */
  perAccount: { max: number; windowSeconds: number };
  /** At most this many sponsored calls in all within the window. */
  global: { max: number; windowSeconds: number };
}

export const DEFAULT_OWNER_SPONSOR_LIMITS: OwnerSponsorLimits = {
  perAccount: { max: 3, windowSeconds: 86_400 },
  global: { max: 20, windowSeconds: 86_400 },
};

export interface OwnerSponsorOptions {
  /** The sponsor's account, base58. A transaction must name exactly this account as its sponsor. */
  sponsor: string;
  registry: RegistryAddresses;
  trustedModules: TrustedModules;
  chain: OwnerSponsorChain;
  budget: SponsorBudget;
  limits?: OwnerSponsorLimits;
  log: Logger;
  now?: () => number;
  remoteAddress?: (c: Context) => string | undefined;
  /** How long the price of energy is kept before it is read again, in milliseconds. Default 300000. */
  rateTtlMs?: number;
}

/** A sliding window of events by key: a count within the last `windowMs`, with room for a taken slot to be given back. */
class SlidingCounter {
  private readonly events = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}
  private live(key: string, now: number): number[] {
    const kept = (this.events.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (kept.length === 0) this.events.delete(key);
    else this.events.set(key, kept);
    return kept;
  }
  has(key: string, now: number): boolean {
    return this.live(key, now).length < this.max;
  }
  take(key: string, now: number): boolean {
    const kept = this.live(key, now);
    if (kept.length >= this.max) return false;
    kept.push(now);
    this.events.set(key, kept);
    return true;
  }
  giveBack(key: string, now: number): void {
    const kept = this.live(key, now);
    kept.pop();
    if (kept.length === 0) this.events.delete(key);
  }
}

const MAX_BODY_BYTES = 16_384;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const SHORT = (text: string): string => text.slice(0, 160);

export function createOwnerSponsorApp(options: OwnerSponsorOptions): Hono {
  const { chain, log, budget } = options;
  const now = options.now ?? Date.now;
  const limits = options.limits ?? DEFAULT_OWNER_SPONSOR_LIMITS;
  const perAccount = new SlidingCounter(limits.perAccount.max, limits.perAccount.windowSeconds * 1000);
  const global = new SlidingCounter(limits.global.max, limits.global.windowSeconds * 1000);
  const edge = new KeyedTokenBuckets({ capacity: 10, refillPerSecond: 0.5, maxKeys: 10_000 }, now);
  const rateTtl = options.rateTtlMs ?? 300_000;
  let cachedRate: { at: number; rate: { numerator: string; denominator: string } } | undefined;
  const app = new Hono();

  const rate = async (): Promise<{ numerator: string; denominator: string }> => {
    if (chain.reader.energyRate === undefined) throw new Error('this reader cannot read the energy rate');
    if (cachedRate === undefined || now() - cachedRate.at > rateTtl)
      cachedRate = { at: now(), rate: await chain.reader.energyRate() };
    return cachedRate.rate;
  };

  app.use('*', secureHeaders());
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.use(
    '*',
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'body_too_large' }, 413) }),
  );
  app.get('/health', (c) => c.json({ ok: true }));

  // What a client needs to build a transaction the service will sign. All of it is configuration, none of it secret.
  app.get('/sponsor/info', (c) =>
    c.json({
      sponsor: options.sponsor,
      registries: options.registry,
      calls: Object.fromEntries(
        Object.entries(OWNER_CALLS).map(([name, call]) => [
          name,
          { registry: call.registry, maxExecutionEnergy: call.maxEnergy },
        ]),
      ),
      metadataKeys: OWNER_METADATA_KEYS,
      maxExpirySeconds: MAX_OWNER_EXPIRY_SECONDS,
      limits,
      budget: budget.snapshot(),
    }),
  );

  const refuse = (c: Context, status: 400 | 403 | 422 | 429 | 503, reason: string, extra: object = {}) => {
    log('warn', 'owner_sponsor_refused', { reason, ...extra });
    return c.json({ error: 'refused', reason }, status);
  };

  app.post('/sponsor/owner-transaction', async (c) => {
    const client = options.remoteAddress?.(c) ?? 'unknown';
    const taken = edge.take(client);
    if (!taken.ok)
      return c.json({ error: 'throttled' }, 429, { 'Retry-After': String(taken.retryAfterSeconds) });
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json'))
      return c.json({ error: 'content_type_must_be_json' }, 415);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'bad_json' }, 400);
    }
    if (!isRecord(body) || Object.keys(body).some((k) => k !== 'transaction'))
      return refuse(c, 400, 'malformed_transaction');

    // 1. the transaction alone: no chain read, no node call
    const tx = parseOwnerTransaction(body['transaction']);
    if (tx === null) return refuse(c, 400, 'malformed_transaction');
    const nowUnix = Math.floor(now() / 1000);
    const policy = checkOwnerTransaction(tx, {
      sponsor: options.sponsor,
      registry: options.registry,
      nowUnix,
    });
    if (policy !== null)
      return refuse(c, 403, policy, { sender: tx.sender, receiveName: tx.receiveName.slice(0, 40) });

    // 2. the rate limits: a slot is taken now and given back if nothing is submitted
    if (!perAccount.take(tx.sender, now()))
      return refuse(c, 429, 'rate_limited_account', { sender: tx.sender });
    if (!global.take('*', now())) {
      perAccount.giveBack(tx.sender, now());
      return refuse(c, 429, 'rate_limited_global');
    }
    const giveBack = (): void => {
      perAccount.giveBack(tx.sender, now());
      global.giveBack('*', now());
    };

    let reservation: ReturnType<SponsorBudget['reserve']> = null;
    // Set immediately before the sponsor signs and submits. From then on a failure may have happened AFTER the transaction reached
    // the node, so the fee may be spent: the reservation is kept at its worst case and the rate-limit slots stay taken.
    let submitting = false;
    try {
      // 3. the chain: the registries run a trusted module, the sender exists and signed exactly this
      const block = await chain.reader.finalizedBlock();
      for (const role of ['keyRegistry', 'agentRegistry'] as const) {
        const moduleRef = await chain.reader.moduleRefAt(options.registry[role], block.hash);
        if (!isTrustedModule(options.trustedModules, role, moduleRef)) {
          giveBack();
          return refuse(c, 403, 'module_untrusted', { registry: role });
        }
      }
      if (chain.reader.accountKeys === undefined) throw new Error('this reader cannot read account keys');
      const keys = await chain.reader.accountKeys(tx.sender, block.hash);
      if (keys === null) {
        giveBack();
        return refuse(c, 403, 'sender_unknown', { sender: tx.sender });
      }
      if (!(await verifyOwnerSenderSignature(tx, keys))) {
        giveBack();
        return refuse(c, 403, 'signature_invalid', { sender: tx.sender });
      }

      // 4. the fee: what this transaction can cost at most, from what it was signed with and the price of energy
      const worstCase = ownerWorstCaseFeeMicroCcd(tx, await rate());
      if (worstCase === null) {
        giveBack();
        return refuse(c, 503, 'fee_unknown');
      }
      // 5. the node: would it be accepted? A call that would fail still costs the sponsor, so it is not signed
      const simulated = await chain.simulate(tx);
      if (!simulated.ok) {
        giveBack();
        return refuse(c, 422, 'would_fail', { sender: tx.sender, detail: SHORT(simulated.detail) });
      }
      reservation = budget.reserve(worstCase);
      if (reservation === null) {
        giveBack();
        log('warn', 'owner_sponsor_budget_exhausted', { ...budget.snapshot() });
        return refuse(c, 503, 'budget_exhausted');
      }

      // 6. the sponsor signs, and only now
      submitting = true;
      const hash = await chain.cosignAndSubmit(ownerSignableJson(tx));
      let finalized: Awaited<ReturnType<OwnerSponsorChain['waitFinalized']>>;
      try {
        finalized = await chain.waitFinalized(hash);
      } catch {
        // submitted, outcome unknown: the fee is spent whatever happened, at its worst case
        reservation.commit(null);
        log('error', 'owner_sponsor_unconfirmed', { transaction: hash, sender: tx.sender });
        return c.json({ error: 'unconfirmed', transaction: hash }, 502);
      }
      reservation.commit(finalized.feeMicroCcd);
      log('info', 'owner_sponsor_fee', {
        transaction: hash,
        sender: tx.sender,
        receiveName: tx.receiveName,
        success: finalized.success,
        feeMicroCcd: finalized.feeMicroCcd === null ? 'unknown' : finalized.feeMicroCcd.toString(),
        worstCaseMicroCcd: worstCase.toString(),
        ...budget.snapshot(),
      });
      if (!finalized.success)
        return c.json({ error: 'failed_on_chain', transaction: hash, block: finalized.block }, 502);
      return c.json({
        transaction: hash,
        block: finalized.block,
        feeMicroCcd: finalized.feeMicroCcd === null ? null : finalized.feeMicroCcd.toString(),
        worstCaseMicroCcd: worstCase.toString(),
      });
    } catch (error) {
      if (submitting) {
        // The sponsor signed and the call to submit failed: the transaction may have reached the node, and a transaction that did
        // costs the sponsor whatever the caller learns. The fee is therefore counted at its worst case and the slots stay taken.
        // (A failure that happened before the transaction left this process is counted too: the budget errs towards spending less.)
        reservation?.commit(null);
        log('error', 'owner_sponsor_unconfirmed', {
          sender: tx.sender,
          receiveName: tx.receiveName,
          name: error instanceof Error ? error.name : 'unknown',
          ...budget.snapshot(),
        });
        return c.json({ error: 'unconfirmed' }, 502);
      }
      // before the sponsor signed: nothing was spent, so the slots and the reservation go back
      if (reservation !== null) {
        reservation.release();
      }
      giveBack();
      log('error', 'owner_sponsor_error', {
        name: error instanceof Error ? error.name : 'unknown',
        message: error instanceof Error ? error.message.slice(0, 120) : '',
      });
      return c.json({ error: 'internal_error' }, 500);
    }
  });

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((error, c) => {
    log('error', 'owner_sponsor_unhandled', { name: error instanceof Error ? error.name : 'unknown' });
    return c.json({ error: 'internal_error' }, 500);
  });
  return app;
}
