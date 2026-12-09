import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import {
  MAX_OWNER_EXPIRY_SECONDS,
  OWNER_METADATA_KEYS,
  PUBLIC_OWNER_CALLS,
  REVOKE_ENTRYPOINT,
  canonicalHash,
  checkOwnerTransaction,
  isTrustedModule,
  ownerSignableJson,
  ownerWorstCaseFeeMicroCcd,
  parseOwnerTransaction,
  readAgentOf,
  verifyAccountMessage,
  type ChainReader,
  type OwnerTransactionRecord,
  type RegistryAddresses,
  type TrustedModules,
} from '@allegedly-autonomous/core';
import { KeyedTokenBuckets } from '@allegedly-autonomous/gate';
import type { Logger } from '../log.js';
import type { DailyBudget } from './budget.js';
import { clientOf } from './guard.js';
import type { ChallengeStore, RollingWindows } from './limits.js';

// The owner sponsor for the browser wallet. The Concordium Browser Wallet (2.12.2) signs a sponsored transaction SPONSOR FIRST:
// `sendSponsoredTransaction(account, transaction, schema)` takes the transaction with the sponsor's signature already on it,
// adds the sender's signature itself and submits it (spec/threat-model.md, section 7). So this service cannot check a sender's
// signature before it signs, as the older owner sponsor does. What replaces that check is the requester proving control of the
// account, before anything is signed:
//
//   1. POST /sponsor/challenge     the requester sends the account and the UNSIGNED transaction it wants sponsored. The service
//      checks the transaction against the allow-list, and answers with a single-use challenge bound to that account and that
//      transaction: a message for the wallet's signMessage.
//   2. the wallet signs the message (signMessage); the website sends the signature and the same transaction to
//   3. POST /sponsor/transaction   the service consumes the challenge (once), reads the account's keys at a FINALIZED block and
//      verifies the signature against them, re-checks everything, takes its limits and a worst-case fee reservation, and only
//      then adds the sponsor's signature. It answers with the sponsored transaction in the form the wallet takes.
//   4. POST /sponsor/report        optional: the website says which transaction it submitted, so the reservation is replaced by
//      the real fee. If it never does, the reservation is settled after the transaction's expiry (below). A transaction this
//      service's node does not know yet, or has not finalized, is answered 202 "pending" and the website asks again (it submitted
//      through the wallet's node); only a node that cannot be read is a 503. A repeat of a settled report gets the same answer.
//
// The reservation: the sponsor pays for a transaction the sender may never submit. The worst case of the fee is reserved when the
// sponsor signs, and held until the transaction's expiry (at most ten minutes). After the expiry, if the sender's next nonce on
// chain has moved past the transaction's nonce, the nonce was used (by this transaction or by another) and the reservation is
// kept at its worst case as spent; if it has not moved, the transaction can never be submitted and the reservation is released.

export interface PublicSponsorChain {
  reader: ChainReader;
  /** Asks the node whether the call would be accepted, run as its sender. Nothing is signed or sent. */
  simulate(tx: OwnerTransactionRecord): Promise<{ ok: boolean; detail: string }>;
  /** The sponsor's signature on the unsigned transaction, as the JSON the wallet takes. Nothing is sent. */
  cosign(tx: OwnerTransactionRecord): Promise<Record<string, unknown>>;
  /** The next nonce of an account, as the node reports it. */
  nextNonce(account: string): Promise<bigint>;
}

export interface PublicSponsorLimits {
  /** Requests per minute for one client address and for one account. */
  requestsPerMinute: { client: number; account: number };
  /** Sponsored transactions in a rolling 24 hours: per account, per client address, and in all. */
  sponsoredPerDay: { account: number; client: number; global: number };
  challengeTtlSeconds: number;
}

export const DEFAULT_PUBLIC_SPONSOR_LIMITS: PublicSponsorLimits = {
  requestsPerMinute: { client: 30, account: 12 },
  // a journey is three sponsored calls (bind, register, revoke); a little room above that for a retry
  sponsoredPerDay: { account: 6, client: 12, global: 90 },
  challengeTtlSeconds: 120,
};

/** The reason an agent revoked through the website carries on chain; the wallet's call must use it or none. */
export const PUBLIC_REVOKE_REASON = 'revoked by its owner on the demo site';

const DAY_MS = 86_400_000;
const SETTLE_GRACE_MS = 120_000;
/** How long, and how many, settled reports are remembered to answer a repeat of one. */
const SETTLED_MEMORY_MS = 3_600_000;
const MAX_SETTLED_MEMORY = 500;
const MAX_BODY_BYTES = 16_384;
const ACCOUNT = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
const TOKEN_ID = /^[0-9a-f]{16}$/;
const HASH = /^[0-9a-f]{64}$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOnly = (v: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(v).every((k) => keys.includes(k));

export interface PublicSponsorOptions {
  sponsor: string;
  registry: RegistryAddresses;
  trustedModules: TrustedModules;
  chain: PublicSponsorChain;
  budget: DailyBudget;
  windows: RollingWindows;
  challenges: ChallengeStore;
  limits?: PublicSponsorLimits;
  log: Logger;
  now?: () => number;
  /** How long the price of energy is kept before it is read again, in milliseconds. Default 300000. */
  rateTtlMs?: number;
}

/** The text the wallet signs. The service builds it again from its own record when the signature comes, never from the request. */
export function challengeMessage(input: {
  account: string;
  receiveName: string;
  digest: string;
  nonce: string;
  expiresAt: number;
}): string {
  return [
    'Allegedly Autonomous: request a sponsored transaction',
    `account: ${input.account}`,
    `call: ${input.receiveName}`,
    `transaction: ${input.digest.slice(0, 32)}`,
    `nonce: ${input.nonce}`,
    `valid until: ${new Date(input.expiresAt).toISOString()}`,
    'Signing this message moves no funds. It asks the sponsor to pay the fee of the call above.',
  ].join('\n');
}

export function createPublicSponsorApp(options: PublicSponsorOptions): Hono {
  const { chain, log, budget, windows, challenges } = options;
  const now = options.now ?? Date.now;
  const limits = options.limits ?? DEFAULT_PUBLIC_SPONSOR_LIMITS;
  const perClient = new KeyedTokenBuckets(
    {
      capacity: limits.requestsPerMinute.client,
      refillPerSecond: limits.requestsPerMinute.client / 60,
      maxKeys: 10_000,
    },
    now,
  );
  const perAccount = new KeyedTokenBuckets(
    {
      capacity: limits.requestsPerMinute.account,
      refillPerSecond: limits.requestsPerMinute.account / 60,
      maxKeys: 10_000,
    },
    now,
  );
  // the reports that settled lately (id -> the transaction and the fee), so that a repeat of one is answered as the first was.
  // In memory only: a repeat after a restart is a 404, which the website treats as "nothing more to report".
  const settledRecently = new Map<string, { at: number; hash: string; feeMicroCcd: string | null }>();
  // and the transaction each of them settled, so that one transaction cannot settle a second reservation (same bounds, same memory)
  const settledHashes = new Map<string, string>();
  const rememberSettled = (id: string, hash: string, feeMicroCcd: string | null): void => {
    settledRecently.set(id, { at: now(), hash, feeMicroCcd });
    settledHashes.set(hash, id);
    while (settledRecently.size > MAX_SETTLED_MEMORY) {
      const oldest = settledRecently.keys().next();
      if (oldest.done === true) break;
      const gone = settledRecently.get(oldest.value);
      settledRecently.delete(oldest.value);
      if (gone !== undefined && settledHashes.get(gone.hash) === oldest.value)
        settledHashes.delete(gone.hash);
    }
  };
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
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json({ error: 'refused', reason: 'body_too_large' }, 413),
    }),
  );

  const refuse = (
    c: Context,
    status: 400 | 401 | 403 | 404 | 409 | 410 | 422 | 429 | 502 | 503,
    reason: string,
    extra: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) => {
    log('warn', 'public_sponsor_refused', { reason, ...extra });
    return c.json({ error: 'refused', reason }, status, headers);
  };

  const info = () => ({
    sponsor: options.sponsor,
    registries: options.registry,
    calls: Object.fromEntries(
      Object.entries(PUBLIC_OWNER_CALLS).map(([name, call]) => [
        name,
        { registry: call.registry, maxExecutionEnergy: call.maxEnergy },
      ]),
    ),
    metadataKeys: OWNER_METADATA_KEYS,
    maxExpirySeconds: MAX_OWNER_EXPIRY_SECONDS,
    revoke: { entrypoint: REVOKE_ENTRYPOINT, reason: PUBLIC_REVOKE_REASON },
    challengeTtlSeconds: limits.challengeTtlSeconds,
    limits,
    budget: {
      remainingCount: budget.snapshot()['remainingCount'],
      exhausted: budget.snapshot()['exhausted'],
    },
  });
  app.get('/sponsor/info', (c) => c.json(info()));

  /** Reads a JSON body of an exact set of keys. A refusal, or the body. */
  const readBody = async (c: Context, keys: readonly string[], optional: readonly string[] = []) => {
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json'))
      return refuse(c, 400, 'content_type_must_be_json');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return refuse(c, 400, 'bad_json');
    }
    if (!isRecord(body) || !hasOnly(body, [...keys, ...optional]) || !keys.every((k) => k in body))
      return refuse(c, 400, 'malformed_request');
    return body;
  };

  /** Requests per minute for the client address (the first thing every route does). */
  const throttleClient = (c: Context): Response | null => {
    const client = clientOf(c);
    const taken = perClient.take(client);
    return taken.ok
      ? null
      : refuse(c, 429, 'rate_limited_client', { client }, { 'Retry-After': String(taken.retryAfterSeconds) });
  };

  /** Requests per minute for one account. */
  const throttleAccount = (c: Context, account: string): Response | null => {
    const taken = perAccount.take(account);
    return taken.ok
      ? null
      : refuse(
          c,
          429,
          'rate_limited_account_minute',
          { account },
          { 'Retry-After': String(taken.retryAfterSeconds) },
        );
  };

  /** The static checks every step makes on the transaction: well formed, the account's own, on the allow-list. */
  const checkTransaction = (
    c: Context,
    raw: unknown,
    account: string,
  ): { tx: OwnerTransactionRecord } | Response => {
    const tx = parseOwnerTransaction(raw, { unsigned: true });
    if (tx === null) return refuse(c, 400, 'malformed_transaction');
    if (tx.sender !== account) return refuse(c, 403, 'account_mismatch', { sender: tx.sender });
    const policy = checkOwnerTransaction(tx, {
      sponsor: options.sponsor,
      registry: options.registry,
      nowUnix: Math.floor(now() / 1000),
      calls: PUBLIC_OWNER_CALLS,
    });
    if (policy !== null)
      return refuse(c, 403, policy, { sender: tx.sender, receiveName: tx.receiveName.slice(0, 40) });
    return { tx };
  };

  /** Revoking: the parameter is exactly the one the service would encode for the claimed agent, and the requester owns it. */
  const checkRevoke = async (
    tx: OwnerTransactionRecord,
    tokenId: unknown,
    blockHash: string,
  ): Promise<string | null> => {
    if (typeof tokenId !== 'string' || !TOKEN_ID.test(tokenId)) return 'revoke_claim_missing';
    const moduleRef = await chain.reader.moduleRefAt(options.registry.agentRegistry, blockHash);
    let matches = false;
    for (const reason of [{ None: [] }, { Some: [PUBLIC_REVOKE_REASON] }]) {
      const expected = await chain.reader.encodeParameter({
        moduleRef,
        contractName: 'CIS-8004',
        entrypoint: 'revoke',
        blockHash,
        json: { reason, token_id: tokenId },
      });
      if (expected === tx.parameterHex) matches = true;
    }
    if (!matches) return 'revoke_parameter_mismatch';
    let record;
    try {
      record = (await readAgentOf(chain.reader, options.registry, tokenId, blockHash)).record;
    } catch {
      return 'agent_unknown';
    }
    if (record === null) return 'agent_unknown';
    if (record.owner !== tx.sender) return 'not_agent_owner';
    if (record.status !== 'Active') return 'agent_not_active';
    return null;
  };

  // 1. the challenge
  app.post('/sponsor/challenge', async (c) => {
    const limited = throttleClient(c);
    if (limited) return limited;
    const body = await readBody(c, ['account', 'transaction'], ['tokenId']);
    if (body instanceof Response) return body;
    const account = body['account'];
    if (typeof account !== 'string' || !ACCOUNT.test(account)) return refuse(c, 400, 'malformed_request');
    const blocked = throttleAccount(c, account);
    if (blocked) return blocked;
    const checked = checkTransaction(c, body['transaction'], account);
    if (checked instanceof Response) return checked;
    const { tx } = checked;
    if (
      tx.receiveName === REVOKE_ENTRYPOINT &&
      (typeof body['tokenId'] !== 'string' || !TOKEN_ID.test(body['tokenId']))
    )
      return refuse(c, 400, 'revoke_claim_missing');
    // saying no early saves the visitor a wallet prompt; the real take of a slot comes when the sponsor signs
    if (!windows.has(`account:${account}`, limits.sponsoredPerDay.account, DAY_MS))
      return refuse(c, 429, 'rate_limited_account', { account });
    const digest = canonicalHash(ownerSignableJson(tx));
    const issued = challenges.issue({ account, digest, client: clientOf(c) });
    if (!issued.ok) return refuse(c, 503, issued.reason);
    return c.json({
      challengeId: issued.id,
      message: challengeMessage({
        account,
        receiveName: tx.receiveName,
        digest,
        nonce: issued.nonce,
        expiresAt: issued.expiresAt,
      }),
      expiresAt: new Date(issued.expiresAt).toISOString(),
      call: tx.receiveName,
      transactionDigest: digest,
    });
  });

  // 3. the sponsor's signature
  app.post('/sponsor/transaction', async (c) => {
    const limited = throttleClient(c);
    if (limited) return limited;
    const body = await readBody(c, ['challengeId', 'signature', 'transaction'], ['tokenId']);
    if (body instanceof Response) return body;
    const challengeId = body['challengeId'];
    if (typeof challengeId !== 'string' || !/^[0-9a-f]{32}$/.test(challengeId))
      return refuse(c, 400, 'malformed_request');

    // the challenge is used up here, whatever follows
    const outcome = challenges.consume(challengeId);
    if (!outcome.ok) {
      const status =
        outcome.reason === 'challenge_expired' ? 410 : outcome.reason === 'challenge_used' ? 409 : 403;
      return refuse(c, status, outcome.reason);
    }
    const challenge = outcome.record;
    const checked = checkTransaction(c, body['transaction'], challenge.account);
    if (checked instanceof Response) return checked;
    const { tx } = checked;
    if (canonicalHash(ownerSignableJson(tx)) !== challenge.digest)
      return refuse(c, 403, 'challenge_mismatch');
    const blocked = throttleAccount(c, challenge.account);
    if (blocked) return blocked;

    const client = clientOf(c);
    const keysTaken: string[] = [];
    const giveBack = (): void => {
      for (const key of keysTaken) windows.giveBack(key, DAY_MS);
      keysTaken.length = 0;
    };
    let reservation: ReturnType<DailyBudget['reserve']> = null;
    try {
      // 2. the account: its keys at a finalized block verify the signature of the challenge message
      const block = await chain.reader.finalizedBlock();
      for (const role of ['keyRegistry', 'agentRegistry'] as const) {
        const moduleRef = await chain.reader.moduleRefAt(options.registry[role], block.hash);
        if (!isTrustedModule(options.trustedModules, role, moduleRef))
          return refuse(c, 403, 'module_untrusted', { registry: role });
      }
      if (chain.reader.accountKeys === undefined) throw new Error('this reader cannot read account keys');
      const keys = await chain.reader.accountKeys(challenge.account, block.hash);
      if (keys === null) return refuse(c, 403, 'account_unknown', { account: challenge.account });
      if (typeof body['signature'] !== 'object' || body['signature'] === null)
        return refuse(c, 400, 'signature_malformed');
      const message = challengeMessage({
        account: challenge.account,
        receiveName: tx.receiveName,
        digest: challenge.digest,
        nonce: challenge.nonce,
        expiresAt: challenge.expiresAt,
      });
      if (!(await verifyAccountMessage(challenge.account, message, body['signature'], keys)))
        return refuse(c, 403, 'signature_invalid', { account: challenge.account });

      // the revoke call: the agent is the requester's own, at the same finalized block
      if (tx.receiveName === REVOKE_ENTRYPOINT) {
        const why = await checkRevoke(tx, body['tokenId'], block.hash);
        if (why !== null) return refuse(c, 403, why, { account: challenge.account });
      }

      // the limits: a slot each for the account, the client and the whole service
      const wanted: [string, number, string][] = [
        [`account:${challenge.account}`, limits.sponsoredPerDay.account, 'rate_limited_account'],
        [`client:${client}`, limits.sponsoredPerDay.client, 'rate_limited_client_daily'],
        ['global', limits.sponsoredPerDay.global, 'rate_limited_global'],
      ];
      for (const [key, max, reason] of wanted) {
        const taken = windows.take(key, max, DAY_MS);
        if (!taken.ok) {
          giveBack();
          return refuse(
            c,
            429,
            reason,
            { account: challenge.account },
            { 'Retry-After': String(taken.retryAfterSeconds) },
          );
        }
        keysTaken.push(key);
      }

      // the fee: the worst case from what the transaction is signed with and the price of energy, reserved before signing
      const worstCase = ownerWorstCaseFeeMicroCcd(tx, await rate());
      if (worstCase === null) {
        giveBack();
        return refuse(c, 503, 'fee_unknown');
      }
      const simulated = await chain.simulate(tx);
      if (!simulated.ok) {
        giveBack();
        return refuse(c, 422, 'would_fail', {
          account: challenge.account,
          detail: simulated.detail.slice(0, 160),
        });
      }
      reservation = budget.reserve(worstCase, {
        account: tx.sender,
        nonce: tx.nonce,
        expiry: Number(tx.expiry),
      });
      if (reservation === null) {
        giveBack();
        log('warn', 'public_sponsor_budget_exhausted', { ...budget.snapshot() });
        return refuse(c, 503, 'budget_exhausted');
      }

      // the sponsor signs, and only now
      const sponsored = await chain.cosign(tx);
      log('info', 'public_sponsor_signed', {
        account: tx.sender,
        call: tx.receiveName,
        nonce: tx.nonce,
        expiry: tx.expiry,
        worstCaseMicroCcd: worstCase.toString(),
        reservation: reservation.id,
      });
      return c.json({
        transaction: sponsored,
        reservationId: reservation.id,
        expiresAt: new Date(Number(tx.expiry) * 1000).toISOString(),
        worstCaseMicroCcd: worstCase.toString(),
      });
    } catch (error) {
      // nothing was signed: the slots and the reservation go back
      reservation?.release();
      giveBack();
      log('error', 'public_sponsor_error', {
        name: error instanceof Error ? error.name : 'unknown',
        message: error instanceof Error ? error.message.slice(0, 120) : '',
      });
      return c.json({ error: 'refused', reason: 'internal_error' }, 503);
    }
  });

  // 4. the report: which transaction the website submitted, so the reservation becomes the real fee
  app.post('/sponsor/report', async (c) => {
    const limited = throttleClient(c);
    if (limited) return limited;
    const body = await readBody(c, ['reservationId', 'transaction']);
    if (body instanceof Response) return body;
    const id = body['reservationId'];
    const hash = body['transaction'];
    if (typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id) || typeof hash !== 'string' || !HASH.test(hash))
      return refuse(c, 400, 'malformed_request');
    const open = budget.pending().find((r) => r.id === id);
    if (open === undefined) {
      // a repeat of a report that already settled (the answer was lost, or the website asked twice) gets the same answer again
      const done = settledRecently.get(id);
      if (done !== undefined && now() - done.at < SETTLED_MEMORY_MS)
        return done.hash === hash
          ? c.json({ status: 'settled', feeMicroCcd: done.feeMicroCcd })
          : refuse(c, 403, 'report_mismatch');
      return refuse(c, 404, 'reservation_unknown');
    }
    if (chain.reader.transactionByHash === undefined) return refuse(c, 503, 'internal_error');
    // A transaction the node does not know yet, or has only received, or has in a block that is not final yet, is PENDING: the
    // reader answers null or a record that is not finalized (the wallet submits to its own node, so right after the submission
    // this service's node may not have it), and the website asks again. Only a node that cannot be read is a 503.
    let found;
    try {
      found = await chain.reader.transactionByHash(hash);
    } catch (error) {
      log('warn', 'public_sponsor_report_unavailable', {
        name: error instanceof Error ? error.name : 'unknown',
        kind: error instanceof Error && 'kind' in error ? String((error as { kind: unknown }).kind) : 'none',
        message: error instanceof Error ? error.message.slice(0, 120) : '',
      });
      return refuse(c, 503, 'chain_unavailable');
    }
    if (found === null || !found.finalized) return c.json({ status: 'pending' }, 202);
    // The reservation settles only for the transaction that was sponsored. What the node reports of a transaction is its sender, its
    // sponsor, its kind and its cost: it does not report the nonce or the expiry, and the sponsor cannot compute the transaction's
    // hash (the hash covers the sender's signature, which the sponsor never sees). So the match is made of what can be known:
    //   - the sender is the account the reservation was made for, and the sponsor is this service;
    //   - it is a contract update (the only thing this service signs), failed or not: a failed one is still paid for;
    //   - the account's nonce of the reservation has been used on chain (the next nonce is past it);
    //   - the transaction has not already settled another reservation (one transaction pays for one reservation).
    if (found.sponsor !== options.sponsor || found.sender !== open.account)
      return refuse(c, 403, 'report_mismatch');
    if (found.type !== 'update' && found.type !== 'failed') return refuse(c, 403, 'report_mismatch');
    if (settledHashes.get(hash) !== undefined && settledHashes.get(hash) !== id)
      return refuse(c, 403, 'report_mismatch');
    if (open.nonce !== undefined) {
      let next: bigint;
      try {
        next = await chain.nextNonce(open.account);
      } catch {
        return refuse(c, 503, 'chain_unavailable');
      }
      if (next <= BigInt(open.nonce)) return refuse(c, 403, 'report_mismatch');
    }
    budget.handle(id).commit(found.cost === null ? null : BigInt(found.cost));
    rememberSettled(id, hash, found.cost);
    log('info', 'public_sponsor_fee', {
      transaction: hash,
      reservation: id,
      feeMicroCcd: found.cost ?? 'unknown',
    });
    return c.json({ status: 'settled', feeMicroCcd: found.cost });
  });

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((error, c) => {
    log('error', 'public_sponsor_unhandled', { name: error instanceof Error ? error.name : 'unknown' });
    return c.json({ error: 'refused', reason: 'internal_error' }, 500);
  });
  return app;
}

/**
 * Settles the reservations whose transaction has expired and was never reported. If the sender's next nonce moved past the
 * transaction's nonce, the nonce was used, by this transaction or by another, so the worst case stays as spent. If it did not,
 * the transaction can never be submitted and the reservation is released. Run every minute or so, and once at start.
 * Returns what it did, for the log.
 */
export async function settleExpiredReservations(options: {
  budget: DailyBudget;
  chain: Pick<PublicSponsorChain, 'nextNonce'>;
  now?: () => number;
  log: Logger;
}): Promise<{ kept: number; released: number; waiting: number }> {
  const now = (options.now ?? Date.now)();
  const result = { kept: 0, released: 0, waiting: 0 };
  for (const r of options.budget.pending()) {
    if (r.account === undefined || r.nonce === undefined || r.expiry === undefined) continue;
    if (now < r.expiry * 1000 + SETTLE_GRACE_MS) {
      result.waiting += 1;
      continue;
    }
    try {
      const next = await options.chain.nextNonce(r.account);
      if (next > BigInt(r.nonce)) {
        options.budget.handle(r.id).commit(null);
        result.kept += 1;
      } else {
        options.budget.handle(r.id).release();
        result.released += 1;
      }
    } catch {
      result.waiting += 1;
    }
  }
  if (result.kept + result.released > 0) options.log('info', 'public_sponsor_settled', { ...result });
  return result;
}
