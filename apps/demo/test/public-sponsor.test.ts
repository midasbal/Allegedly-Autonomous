import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  Energy,
  Parameter,
  ReceiveName,
  SequenceNumber,
  Transaction,
  TransactionExpiry,
  buildBasicAccountSigner,
  signMessage,
} from '@concordium/web-sdk';
import {
  ChainReadError,
  TESTNET_REGISTRY,
  sponsorSignOwnerTransaction,
  type OwnerTransactionRecord,
  type TransactionRecord,
} from '@allegedly-autonomous/core';
import {
  throwawayAccount,
  toJsonSafe,
  type TestAccount,
} from '../../../packages/core/test/support/ccd-tx.js';
import { WORLD_BLOCK, newWorld, nativeReader } from '../../../packages/core/test/support/native-world.js';
import { DailyBudget } from '../src/public/budget.js';
import { ChallengeStore, RollingWindows } from '../src/public/limits.js';
import {
  DEFAULT_PUBLIC_SPONSOR_LIMITS,
  PUBLIC_REVOKE_REASON,
  createPublicSponsorApp,
  settleExpiredReservations,
  type PublicSponsorChain,
  type PublicSponsorLimits,
} from '../src/public/sponsor.js';
import { PublicState } from '../src/public/state.js';

// The public sponsor over a constructed chain: real SDK transactions and signatures made with throwaway keys, a fake node that
// records what reached it. A refusal is shown to have happened BEFORE the sponsor signed: `signed` stays empty and the budget
// holds nothing.
const NOW_MS = Date.parse(WORLD_BLOCK.slotTime);
const NOW = Math.floor(NOW_MS / 1000);
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};
const sponsor = throwawayAccount();
const owner = throwawayAccount();
const other = throwawayAccount();
const stranger = throwawayAccount();
const KEY = TESTNET_REGISTRY.keyRegistry;
const AGENT = TESTNET_REGISTRY.agentRegistry;
const RATE = { numerator: '8960', denominator: '1' };
const OWN_TOKEN = '6b06000000000000';
const OTHER_TOKEN = '6c06000000000000';
const REVOKED_TOKEN = '6d06000000000000';
const hexOf = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('hex');
const revokeHex = (token: string, reason: unknown = { None: [] }): string =>
  hexOf(['revoke', { reason, token_id: token }]);

async function unsigned(args: {
  sender?: TestAccount;
  contract?: { index: string; subindex: string };
  receiveName?: string;
  parameterHex?: string;
  energy?: number;
  nonce?: number;
  expiry?: number;
  sponsorAddress?: string;
  amount?: bigint;
}): Promise<Record<string, unknown>> {
  const contract = args.contract ?? KEY;
  const built = Transaction.updateContract(
    {
      amount: CcdAmount.fromMicroCcd(args.amount ?? 0n),
      address: ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex)),
      receiveName: ReceiveName.fromString(args.receiveName ?? 'CIS-8.registerExternalKey'),
      message: Parameter.fromHexString(args.parameterHex ?? '0102'),
    },
    Energy.create(BigInt(args.energy ?? 4000)),
  )
    .addMetadata({
      sender: AccountAddress.fromBase58((args.sender ?? owner).address),
      nonce: SequenceNumber.create(args.nonce ?? 1),
      expiry: TransactionExpiry.fromEpochSeconds(args.expiry ?? NOW + 300),
    })
    .addSponsor(AccountAddress.fromBase58(args.sponsorAddress ?? sponsor.address))
    .build();
  return toJsonSafe(Transaction.toJSON(built as never)) as Record<string, unknown>;
}
const registerAgent = (over: Parameters<typeof unsigned>[0] = {}) =>
  unsigned({ contract: AGENT, receiveName: 'CIS-8004.register', ...over });
const revoke = (token: string, over: Parameters<typeof unsigned>[0] = {}) =>
  unsigned({
    contract: AGENT,
    receiveName: 'CIS-8004.revoke',
    parameterHex: revokeHex(token),
    ...over,
  });

interface Rig {
  app: ReturnType<typeof createPublicSponsorApp>;
  signed: OwnerTransactionRecord[];
  simulated: number[];
  budget: DailyBudget;
  state: PublicState;
  windows: RollingWindows;
  challenges: ChallengeStore;
  logs: string[];
  clock: { now: number };
  dir: string;
  nonces: Record<string, bigint>;
  transactions: Record<string, TransactionRecord>;
  lookup: { behave?: (hash: string) => Promise<TransactionRecord | null> };
  chain: PublicSponsorChain;
}

async function rig(
  options: {
    limits?: PublicSponsorLimits;
    maxPerDay?: bigint;
    simulate?: PublicSponsorChain['simulate'];
    dir?: string;
  } = {},
): Promise<Rig> {
  const world = newWorld({
    keys: { [owner.address]: owner.keys, [other.address]: other.keys },
    agents: {
      [OWN_TOKEN]: { owner: owner.address, wallet: null },
      [OTHER_TOKEN]: { owner: other.address, wallet: null },
      [REVOKED_TOKEN]: { owner: owner.address, status: 'Revoked', wallet: null },
    },
  });
  const nonces: Record<string, bigint> = {};
  const transactions: Record<string, TransactionRecord> = {};
  // `lookup.behave`, when a test sets it, replaces what the reader says of a transaction (a failure, a delay)
  const lookup: { behave?: (hash: string) => Promise<TransactionRecord | null> } = {};
  const reader = {
    ...nativeReader(world),
    energyRate: () => Promise.resolve(RATE),
    transactionByHash: (hash: string) =>
      lookup.behave ? lookup.behave(hash) : Promise.resolve(transactions[hash] ?? null),
  };
  const signed: OwnerTransactionRecord[] = [];
  const simulated: number[] = [];
  const chain: PublicSponsorChain = {
    reader,
    simulate:
      options.simulate ??
      ((tx) => {
        simulated.push(1);
        void tx;
        return Promise.resolve({ ok: true, detail: '1815 energy' });
      }),
    cosign: (tx) => {
      signed.push(tx);
      return sponsorSignOwnerTransaction(tx, buildBasicAccountSigner(sponsor.privateKeyHex));
    },
    nextNonce: (account) => Promise.resolve(nonces[account] ?? 1n),
  };
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'aa-public-'));
  const state = await PublicState.open(dir);
  const clock = { now: NOW_MS };
  const now = () => clock.now;
  const budget = new DailyBudget(state, {
    key: 'ccd',
    maxPerDay: options.maxPerDay ?? 1_000_000_000n,
    maxCountPerDay: 50,
    defaultWorstCase: 50_000_000n,
    now,
  });
  const windows = new RollingWindows(state, now);
  const challenges = new ChallengeStore(state, { ttlSeconds: 120, maxOpen: 100, maxPerAccount: 5, now });
  const logs: string[] = [];
  const app = createPublicSponsorApp({
    sponsor: sponsor.address,
    registry: TESTNET_REGISTRY,
    trustedModules: MODULES,
    chain,
    budget,
    windows,
    challenges,
    limits: options.limits ?? DEFAULT_PUBLIC_SPONSOR_LIMITS,
    log: (level, msg, fields) => void logs.push(JSON.stringify({ level, msg, ...fields })),
    now,
  });
  return {
    app,
    signed,
    simulated,
    budget,
    state,
    windows,
    challenges,
    logs,
    clock,
    dir,
    nonces,
    transactions,
    lookup,
    chain,
  };
}

// the app reads the client address from the guard's variable; these tests run the sponsor behind a tiny stand-in for the guard
// (the real guard is tested in public-guard.test.ts)
const behindGuard = (r: Rig, client: () => string) => {
  const root = new Hono<{ Variables: { clientIp: string } }>();
  root.use('*', async (c, next) => {
    c.set('clientIp', client());
    return next();
  });
  root.route('/', r.app);
  return root;
};

let r: Rig;
let root: ReturnType<typeof behindGuard>;
let currentClient = '203.0.113.7';
beforeEach(async () => {
  r = await rig();
  currentClient = '203.0.113.7';
  root = behindGuard(r, () => currentClient);
});

const send = (path: string, body: unknown) =>
  root.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const json = async (response: Response) => (await response.json()) as Record<string, any>;

/** The whole requester side: ask for a challenge, sign its message as the account, ask for the sponsor's signature. */
async function journey(
  transaction: Record<string, unknown>,
  options: { account?: TestAccount; signer?: TestAccount; tokenId?: string; account2?: string } = {},
) {
  const account = options.account ?? owner;
  const challenge = await send('/sponsor/challenge', {
    account: account.address,
    transaction,
    ...(options.tokenId ? { tokenId: options.tokenId } : {}),
  });
  const challenged = await json(challenge);
  if (challenge.status !== 200)
    return { challenge, challenged, response: undefined, body: undefined, signature: undefined };
  const signature = await signMessage(
    AccountAddress.fromBase58(account.address),
    challenged['message'] as string,
    buildBasicAccountSigner((options.signer ?? account).privateKeyHex),
  );
  const response = await send('/sponsor/transaction', {
    challengeId: challenged['challengeId'],
    signature,
    transaction,
    ...(options.tokenId ? { tokenId: options.tokenId } : {}),
  });
  return { challenge, challenged, response, body: await json(response), signature };
}

describe('the allowed calls, sponsor first', () => {
  it('signs a key binding after the account proved itself, and what it returns completes in the wallet', async () => {
    const { response, body: answer } = await journey(await unsigned({}));
    const body = answer!;
    expect(response!.status).toBe(200);
    expect(r.signed).toHaveLength(1);
    expect(r.simulated).toHaveLength(1);
    expect(body['reservationId']).toMatch(/^[0-9a-f]{24}$/);
    expect(body['expiresAt']).toBe(new Date((NOW + 300) * 1000).toISOString());
    // the form the wallet takes: integers in the header, the sponsor's signature on, the sender's map empty
    const sponsored = body['transaction'] as {
      signatures: Record<string, unknown>;
      header: Record<string, unknown>;
    };
    expect(sponsored.signatures['sender']).toEqual({});
    expect(Object.keys(sponsored.signatures['sponsor'] as object)).toEqual(['0']);
    expect(typeof sponsored.header['nonce']).toBe('number');
    expect(typeof sponsored.header['executionEnergyAmount']).toBe('number');
    // what the wallet does next: read it back, sign as the sender, and it finalizes
    const signable = Transaction.signableFromJSON(sponsored);
    const both = await Transaction.sign(signable as never, buildBasicAccountSigner(owner.privateKeyHex));
    expect(() => Transaction.finalize(both as never)).not.toThrow();
    // a reservation, at the worst case, stays open until the transaction expires
    expect(r.budget.snapshot()).toMatchObject({ count: 0 });
    expect(r.budget.pending()).toHaveLength(1);
  });

  it('signs an agent registration too', async () => {
    const { response } = await journey(await registerAgent());
    expect(response!.status).toBe(200);
    expect(r.signed[0]!.receiveName).toBe('CIS-8004.register');
  });

  it('refuses a call that is not on the list, before anything is signed', async () => {
    const { challenge, challenged } = await journey(
      await unsigned({ receiveName: 'CIS-8004.transfer', contract: AGENT }),
    );
    expect(challenge.status).toBe(403);
    expect(challenged['reason']).toBe('entrypoint_not_allowed');
    expect(r.signed).toHaveLength(0);
    expect(r.budget.pending()).toHaveLength(0);
  });

  it('refuses CCD attached, the wrong sponsor, the wrong registry, too much energy, an expired or distant expiry', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [await unsigned({ amount: 1n }), 'amount_not_zero'],
      [await unsigned({ sponsorAddress: other.address }), 'sponsor_not_fee_payer'],
      [await unsigned({ contract: { index: '1', subindex: '0' } }), 'contract_not_trusted'],
      [await unsigned({ energy: 600_000 }), 'energy_too_high'],
      [await unsigned({ expiry: NOW - 5 }), 'expired'],
      [await unsigned({ expiry: NOW + 6000 }), 'expiry_too_far'],
    ];
    for (const [tx, reason] of cases) {
      const outcome = await journey(tx);
      expect(outcome.challenged['reason'], reason).toBe(reason);
    }
    expect(r.signed).toHaveLength(0);
  });

  it('refuses a transaction that already carries a signature, or the wrong shape', async () => {
    const tx = (await unsigned({})) as { signatures: { sender: Record<string, unknown> } };
    tx.signatures.sender = { '0': { '0': 'a'.repeat(128) } };
    const outcome = await journey(tx);
    expect(outcome.challenged['reason']).toBe('malformed_transaction');
    const odd = await send('/sponsor/challenge', { account: owner.address, transaction: { version: 1 } });
    expect(odd.status).toBe(400);
    expect((await json(odd))['reason']).toBe('malformed_transaction');
  });
});

describe('the challenge', () => {
  it('is bound to the account and the transaction, and its message names both', async () => {
    const tx = await unsigned({});
    const { challenged } = await journey(tx);
    expect(challenged['message']).toContain(`account: ${owner.address}`);
    expect(challenged['message']).toContain('call: CIS-8.registerExternalKey');
    expect(challenged['message']).toContain(
      `nonce: ${r.state.data.challenges[challenged['challengeId']]!.nonce}`,
    );
    expect(challenged['transactionDigest']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is refused when the account is not the sender of the transaction', async () => {
    const outcome = await journey(await unsigned({ sender: other }), { account: owner });
    expect(outcome.challenge.status).toBe(403);
    expect(outcome.challenged['reason']).toBe('account_mismatch');
  });

  it('is single use: the second presentation is refused', async () => {
    const tx = await unsigned({});
    const first = await journey(tx);
    expect(first.response!.status).toBe(200);
    const again = await send('/sponsor/transaction', {
      challengeId: first.challenged['challengeId'],
      signature: first.signature,
      transaction: tx,
    });
    expect(again.status).toBe(409);
    expect((await json(again))['reason']).toBe('challenge_used');
    expect(r.signed).toHaveLength(1);
  });

  it('expires: after its time it is refused, and used up', async () => {
    const tx = await unsigned({});
    const challenged = await json(
      await send('/sponsor/challenge', { account: owner.address, transaction: tx }),
    );
    const signature = await signMessage(
      AccountAddress.fromBase58(owner.address),
      challenged['message'],
      buildBasicAccountSigner(owner.privateKeyHex),
    );
    r.clock.now += 121_000;
    const late = await send('/sponsor/transaction', {
      challengeId: challenged['challengeId'],
      signature,
      transaction: tx,
    });
    expect(late.status).toBe(410);
    expect((await json(late))['reason']).toBe('challenge_expired');
    r.clock.now += 1_000;
    const retry = await send('/sponsor/transaction', {
      challengeId: challenged['challengeId'],
      signature,
      transaction: tx,
    });
    expect((await json(retry))['reason']).toBe('challenge_used');
    expect(r.signed).toHaveLength(0);
  });

  it('is refused when unknown', async () => {
    const tx = await unsigned({});
    const response = await send('/sponsor/transaction', {
      challengeId: 'f'.repeat(32),
      signature: {},
      transaction: tx,
    });
    expect(response.status).toBe(403);
    expect((await json(response))['reason']).toBe('challenge_unknown');
  });

  it('is refused when the signature is by another account, or of another message, or malformed', async () => {
    const tx = await unsigned({});
    const byStranger = await journey(tx, { signer: stranger });
    expect(byStranger.response!.status).toBe(403);
    expect(byStranger.body!['reason']).toBe('signature_invalid');

    // a valid signature of the account, but of a different message (another challenge's)
    const a = await json(await send('/sponsor/challenge', { account: owner.address, transaction: tx }));
    const b = await json(await send('/sponsor/challenge', { account: owner.address, transaction: tx }));
    const signedB = await signMessage(
      AccountAddress.fromBase58(owner.address),
      b['message'],
      buildBasicAccountSigner(owner.privateKeyHex),
    );
    const mixed = await send('/sponsor/transaction', {
      challengeId: a['challengeId'],
      signature: signedB,
      transaction: tx,
    });
    expect((await json(mixed))['reason']).toBe('signature_invalid');

    const c = await json(await send('/sponsor/challenge', { account: owner.address, transaction: tx }));
    const malformed = await send('/sponsor/transaction', {
      challengeId: c['challengeId'],
      signature: { '0': { '0': 'xyz' } },
      transaction: tx,
    });
    expect((await json(malformed))['reason']).toBe('signature_invalid');
    expect(r.signed).toHaveLength(0);
  });

  it('is refused when the transaction changed after the challenge was issued', async () => {
    const challenged = await json(
      await send('/sponsor/challenge', { account: owner.address, transaction: await unsigned({}) }),
    );
    const signature = await signMessage(
      AccountAddress.fromBase58(owner.address),
      challenged['message'],
      buildBasicAccountSigner(owner.privateKeyHex),
    );
    const changed = await send('/sponsor/transaction', {
      challengeId: challenged['challengeId'],
      signature,
      transaction: await unsigned({ nonce: 2 }),
    });
    expect(changed.status).toBe(403);
    expect((await json(changed))['reason']).toBe('challenge_mismatch');
    expect(r.signed).toHaveLength(0);
  });

  it('is refused for an account the chain does not know, however well it signs', async () => {
    const outcome = await journey(await unsigned({ sender: stranger }), { account: stranger });
    expect(outcome.response!.status).toBe(403);
    expect(outcome.body!['reason']).toBe('account_unknown');
  });

  it('is bounded: no more than the configured number open for one account', async () => {
    for (let i = 0; i < 5; i += 1) {
      const response = await send('/sponsor/challenge', {
        account: owner.address,
        transaction: await unsigned({ nonce: i + 1 }),
      });
      expect(response.status).toBe(200);
    }
    const sixth = await send('/sponsor/challenge', {
      account: owner.address,
      transaction: await unsigned({ nonce: 9 }),
    });
    expect(sixth.status).toBe(503);
    expect((await json(sixth))['reason']).toBe('challenges_busy');
  });
});

describe('revoking an agent', () => {
  it('signs the revoke of the requester own agent, with the reason the service knows or none', async () => {
    const none = await journey(await revoke(OWN_TOKEN), { tokenId: OWN_TOKEN });
    expect(none.response!.status).toBe(200);
    const withReason = await journey(
      await revoke(OWN_TOKEN, {
        parameterHex: revokeHex(OWN_TOKEN, { Some: [PUBLIC_REVOKE_REASON] }),
        nonce: 2,
      }),
      { tokenId: OWN_TOKEN },
    );
    expect(withReason.response!.status).toBe(200);
  });

  it("refuses the revoke of someone else's agent", async () => {
    const { response, body } = await journey(await revoke(OTHER_TOKEN), { tokenId: OTHER_TOKEN });
    expect(response!.status).toBe(403);
    expect(body!['reason']).toBe('not_agent_owner');
    expect(r.signed).toHaveLength(0);
    expect(r.budget.pending()).toHaveLength(0);
  });

  it('refuses an agent that is not active, one that does not exist, and a missing or mismatched claim', async () => {
    const revoked = await journey(await revoke(REVOKED_TOKEN), { tokenId: REVOKED_TOKEN });
    expect(revoked.body!['reason']).toBe('agent_not_active');
    const unknown = await journey(await revoke('7e06000000000000', { nonce: 3 }), {
      tokenId: '7e06000000000000',
    });
    expect(unknown.body!['reason']).toBe('agent_unknown');
    const noClaim = await send('/sponsor/challenge', {
      account: owner.address,
      transaction: await revoke(OWN_TOKEN, { nonce: 4 }),
    });
    expect(noClaim.status).toBe(400);
    expect((await json(noClaim))['reason']).toBe('revoke_claim_missing');
    // the claim says one agent, the call carries the parameter of another (someone else's): the parameter is what counts
    const lie = await journey(await revoke(OTHER_TOKEN, { nonce: 5 }), { tokenId: OWN_TOKEN });
    expect(lie.body!['reason']).toBe('revoke_parameter_mismatch');
    // a reason the service does not know is not sponsored (it would let a caller write text on chain through the sponsor)
    const reason = await journey(
      await revoke(OWN_TOKEN, {
        parameterHex: revokeHex(OWN_TOKEN, { Some: ['anything I like'] }),
        nonce: 6,
      }),
      { tokenId: OWN_TOKEN },
    );
    expect(reason.body!['reason']).toBe('revoke_parameter_mismatch');
    expect(r.signed).toHaveLength(0);
  });
});

describe('the limits', () => {
  it('per client: requests per minute', async () => {
    r = await rig({
      limits: { ...DEFAULT_PUBLIC_SPONSOR_LIMITS, requestsPerMinute: { client: 3, account: 100 } },
    });
    root = behindGuard(r, () => currentClient);
    const tx = await unsigned({});
    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1)
      codes.push((await send('/sponsor/challenge', { account: owner.address, transaction: tx })).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    const refused = await send('/sponsor/challenge', { account: owner.address, transaction: tx });
    expect((await json(refused))['reason']).toBe('rate_limited_client');
    expect(refused.headers.get('Retry-After')).toMatch(/^\d+$/);
    // another client address has its own allowance
    currentClient = '198.51.100.9';
    expect((await send('/sponsor/challenge', { account: owner.address, transaction: tx })).status).toBe(200);
  });

  it('per account: requests per minute, apart from the client', async () => {
    r = await rig({
      limits: { ...DEFAULT_PUBLIC_SPONSOR_LIMITS, requestsPerMinute: { client: 100, account: 2 } },
    });
    root = behindGuard(r, () => currentClient);
    const tx = await unsigned({});
    const codes: number[] = [];
    for (let i = 0; i < 4; i += 1)
      codes.push((await send('/sponsor/challenge', { account: owner.address, transaction: tx })).status);
    expect(codes).toEqual([200, 200, 429, 429]);
    expect(
      (await json(await send('/sponsor/challenge', { account: owner.address, transaction: tx })))['reason'],
    ).toBe('rate_limited_account_minute');
  });

  it('per account, per client and in all: sponsored transactions a day, kept across a restart', async () => {
    const limits = {
      ...DEFAULT_PUBLIC_SPONSOR_LIMITS,
      sponsoredPerDay: { account: 2, client: 3, global: 4 },
    };
    r = await rig({ limits });
    root = behindGuard(r, () => currentClient);
    expect((await journey(await unsigned({ nonce: 1 }))).response!.status).toBe(200);
    expect((await journey(await unsigned({ nonce: 2 }))).response!.status).toBe(200);
    const third = await journey(await unsigned({ nonce: 3 }));
    expect(third.challenge.status).toBe(429);
    expect(third.challenged['reason']).toBe('rate_limited_account');

    // the same client, another account: the client's own limit (3) is next
    const otherJourney = await journey(await unsigned({ sender: other, nonce: 1 }), { account: other });
    expect(otherJourney.response!.status).toBe(200);
    const fourth = await journey(await unsigned({ sender: other, nonce: 2 }), { account: other });
    expect(fourth.body!['reason']).toBe('rate_limited_client_daily');
    expect(fourth.response!.headers.get('Retry-After')).toMatch(/^\d+$/);

    // a restart does not give the allowance back
    await r.state.flush();
    const reopened = await rig({ limits, dir: r.dir });
    reopened.clock.now = r.clock.now;
    expect(reopened.windows.has(`account:${owner.address}`, 2, 86_400_000)).toBe(false);
    expect(reopened.windows.has('global', 4, 86_400_000)).toBe(true);
    // and the allowance returns after a day
    reopened.clock.now += 86_400_001;
    expect(reopened.windows.has(`account:${owner.address}`, 2, 86_400_000)).toBe(true);
  });

  it('globally: the daily total', async () => {
    const limits = {
      ...DEFAULT_PUBLIC_SPONSOR_LIMITS,
      sponsoredPerDay: { account: 5, client: 5, global: 1 },
    };
    r = await rig({ limits });
    root = behindGuard(r, () => currentClient);
    expect((await journey(await unsigned({ nonce: 1 }))).response!.status).toBe(200);
    currentClient = '198.51.100.9';
    const second = await journey(await unsigned({ sender: other, nonce: 1 }), { account: other });
    expect(second.body!['reason']).toBe('rate_limited_global');
  });

  it('gives the slots back when nothing was signed', async () => {
    r = await rig({
      limits: { ...DEFAULT_PUBLIC_SPONSOR_LIMITS, sponsoredPerDay: { account: 1, client: 1, global: 1 } },
      simulate: () => Promise.resolve({ ok: false, detail: 'a failure' }),
    });
    root = behindGuard(r, () => currentClient);
    const failed = await journey(await unsigned({}));
    expect(failed.response!.status).toBe(422);
    expect(failed.body!['reason']).toBe('would_fail');
    expect(r.signed).toHaveLength(0);
    expect(r.windows.has(`account:${owner.address}`, 1, 86_400_000)).toBe(true);
    expect(r.budget.pending()).toHaveLength(0);
  });
});

describe('the budget', () => {
  it('stops when the day is spent, before the sponsor signs, and says why', async () => {
    r = await rig({ maxPerDay: 1_000n });
    root = behindGuard(r, () => currentClient);
    const { response, body } = await journey(await unsigned({}));
    expect(response!.status).toBe(503);
    expect(body!['reason']).toBe('budget_exhausted');
    expect(r.signed).toHaveLength(0);
    expect(r.windows.has(`account:${owner.address}`, 6, 86_400_000)).toBe(true);
  });

  it('holds the worst case while the transaction can still be used, then settles it after the expiry', async () => {
    const { body } = await journey(await unsigned({ nonce: 7 }));
    const worst = BigInt(body!['worstCaseMicroCcd']);
    expect(worst).toBeGreaterThan(0n);
    expect(r.budget.snapshot()).toMatchObject({ reserved: worst.toString(), spent: '0' });

    // before the expiry: waiting
    expect(
      await settleExpiredReservations({
        budget: r.budget,
        chain: r.chain,
        now: () => r.clock.now,
        log: () => undefined,
      }),
    ).toEqual({
      kept: 0,
      released: 0,
      waiting: 1,
    });
    // after it, nonce never used: the transaction can never be submitted, so the reservation goes back
    r.clock.now += 600_000;
    r.nonces[owner.address] = 7n;
    const unused = await settleExpiredReservations({
      budget: r.budget,
      chain: r.chain,
      now: () => r.clock.now,
      log: () => undefined,
    });
    expect(unused).toEqual({ kept: 0, released: 1, waiting: 0 });
    expect(r.budget.snapshot()).toMatchObject({ reserved: '0', spent: '0' });
  });

  it('keeps the worst case as spent when the nonce was used', async () => {
    const { body } = await journey(await unsigned({ nonce: 7 }));
    r.clock.now += 600_000;
    r.nonces[owner.address] = 8n;
    const used = await settleExpiredReservations({
      budget: r.budget,
      chain: r.chain,
      now: () => r.clock.now,
      log: () => undefined,
    });
    expect(used).toEqual({ kept: 1, released: 0, waiting: 0 });
    expect(r.budget.snapshot()).toMatchObject({ reserved: '0', spent: body!['worstCaseMicroCcd'], count: 1 });
  });

  it('replaces the reservation with the real fee when the website reports the transaction', async () => {
    const { body } = await journey(await unsigned({ nonce: 7 }));
    const hash = 'ab'.repeat(32);
    const pending = await send('/sponsor/report', {
      reservationId: body!['reservationId'],
      transaction: hash,
    });
    expect(pending.status).toBe(202);
    // the transaction was finalized, so the account's nonce 7 is used and the next one is 8
    r.nonces[owner.address] = 8n;
    r.transactions[hash] = {
      hash,
      blockHash: 'e'.repeat(64),
      finalized: true,
      success: true,
      sender: owner.address,
      sponsor: sponsor.address,
      type: 'update',
      recipient: null,
      amount: '0',
      cost: '21000000',
    } as unknown as TransactionRecord;
    const settled = await send('/sponsor/report', {
      reservationId: body!['reservationId'],
      transaction: hash,
    });
    expect(settled.status).toBe(200);
    expect(await json(settled)).toMatchObject({ status: 'settled', feeMicroCcd: '21000000' });
    expect(r.budget.snapshot()).toMatchObject({ reserved: '0', spent: '21000000', count: 1 });
    // a report for a transaction of another account is refused
    const second = await journey(await unsigned({ nonce: 8 }));
    const foreign = 'cd'.repeat(32);
    r.transactions[foreign] = {
      ...r.transactions[hash]!,
      hash: foreign,
      sender: other.address,
    } as TransactionRecord;
    const mismatch = await send('/sponsor/report', {
      reservationId: second.body!['reservationId'],
      transaction: foreign,
    });
    expect(mismatch.status).toBe(403);
    expect((await json(mismatch))['reason']).toBe('report_mismatch');
  });

  describe('the report of a transaction the wallet has only just submitted', () => {
    const HASH_A = '4d'.repeat(32);
    const record = (over: Record<string, unknown> = {}) =>
      ({
        hash: HASH_A,
        blockHash: 'e'.repeat(64),
        finalized: true,
        success: true,
        sender: owner.address,
        sponsor: sponsor.address,
        type: 'update',
        recipient: null,
        amount: null,
        asset: null,
        cost: '23533417',
        ...over,
      }) as unknown as TransactionRecord;
    const report = (reservationId: unknown, transaction = HASH_A) =>
      send('/sponsor/report', { reservationId, transaction });
    // a reservation for the account's nonce 7; the transaction that used it was finalized, so the next nonce on chain is 8
    const open = async () => {
      const id = (await journey(await unsigned({ nonce: 7 }))).body!['reservationId'] as string;
      r.nonces[owner.address] = 8n;
      return id;
    };
    const HASH_B = '5e'.repeat(32);

    it('is pending (202), not chain_unavailable, while the node has it in a block that is not final yet', async () => {
      const id = await open();
      r.transactions[HASH_A] = record({ finalized: false });
      const answer = await report(id);
      expect(answer.status).toBe(202);
      expect(await json(answer)).toEqual({ status: 'pending' });
      // nothing was spent or released: the reservation waits for the report that follows
      expect(r.budget.pending().map((p) => p.id)).toEqual([id]);
      expect(r.budget.snapshot()).toMatchObject({ spent: '0', count: 0 });
    });

    it('is pending (202) while the node does not know the transaction yet, and settles when it does', async () => {
      const id = await open();
      expect((await report(id)).status).toBe(202);
      expect((await report(id)).status).toBe(202);
      r.transactions[HASH_A] = record();
      const settled = await report(id);
      expect(settled.status).toBe(200);
      expect(await json(settled)).toMatchObject({ status: 'settled', feeMicroCcd: '23533417' });
      expect(r.budget.snapshot()).toMatchObject({ reserved: '0', spent: '23533417', count: 1 });
    });

    it('is a 503 chain_unavailable only when the node cannot be read, keeps the reservation, and the next report can settle it', async () => {
      const id = await open();
      r.lookup.behave = () => Promise.reject(new ChainReadError('network', 'connection reset by the node'));
      const down = await report(id);
      expect(down.status).toBe(503);
      expect(await json(down)).toEqual({ error: 'refused', reason: 'chain_unavailable' });
      expect(r.budget.pending().map((p) => p.id)).toEqual([id]);
      // the cause is in the log, as scalars (the kind and the message), not only in the status
      const entry = r.logs
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((l) => l['msg'] === 'public_sponsor_report_unavailable');
      expect(entry).toMatchObject({ level: 'warn', name: 'ChainReadError', kind: 'network' });
      delete r.lookup.behave;
      r.transactions[HASH_A] = record();
      expect((await report(id)).status).toBe(200);
    });

    it('a failure of any other kind (a rate limit, an error nobody expected) is a 503 too, and never settles', async () => {
      const id = await open();
      for (const failure of [
        new ChainReadError('rate_limited', '429'),
        new TypeError('boom'),
        new Error('x'),
      ]) {
        r.lookup.behave = () => Promise.reject(failure);
        expect((await report(id)).status, failure.message).toBe(503);
      }
      expect(r.budget.snapshot()).toMatchObject({ spent: '0', count: 0 });
    });

    it('is idempotent: a repeat of a settled report gets the same answer, and the fee is counted once', async () => {
      const id = await open();
      r.transactions[HASH_A] = record();
      const first = await report(id);
      const second = await report(id);
      expect(second.status).toBe(200);
      expect(await json(second)).toEqual(await json(first));
      expect(r.budget.snapshot()).toMatchObject({ reserved: '0', spent: '23533417', count: 1 });
      // the same reservation with another transaction is not the report that settled it
      const other = 'ee'.repeat(32);
      r.transactions[other] = record({ hash: other });
      const mismatch = await report(id, other);
      expect(mismatch.status).toBe(403);
      expect((await json(mismatch))['reason']).toBe('report_mismatch');
      // two reports at once commit once
      const second2 = await open();
      r.transactions[HASH_B] = record({ hash: HASH_B });
      const both = await Promise.all([report(second2, HASH_B), report(second2, HASH_B)]);
      expect(both.map((x) => x.status)).toEqual([200, 200]);
      expect(r.budget.snapshot()).toMatchObject({ reserved: '0', spent: '47066834', count: 2 });
    });

    describe('settles a reservation only for the transaction that was sponsored (403 report_mismatch otherwise)', () => {
      const refused = async (answer: Response) => {
        expect(answer.status).toBe(403);
        expect((await json(answer))['reason']).toBe('report_mismatch');
      };

      it('refuses a transaction that is not a contract update, and keeps the reservation open', async () => {
        const id = await open();
        for (const type of ['transfer', 'registerData', 'updateCredentials']) {
          r.transactions[HASH_A] = record({ type });
          await refused(await report(id));
        }
        expect(r.budget.pending().map((p) => p.id)).toEqual([id]);
        expect(r.budget.snapshot()).toMatchObject({ spent: '0', count: 0 });
      });

      it('settles a failed contract update: the sponsor paid for it all the same', async () => {
        const id = await open();
        r.transactions[HASH_A] = record({ type: 'failed', success: false });
        expect((await report(id)).status).toBe(200);
        expect(r.budget.snapshot()).toMatchObject({ reserved: '0', spent: '23533417', count: 1 });
      });

      it('refuses a transaction of the account when the reservation’s nonce has not been used on chain', async () => {
        const id = await open();
        // the account's next nonce is still 7: nonce 7 is not used, so this transaction cannot be the one that was sponsored
        r.nonces[owner.address] = 7n;
        r.transactions[HASH_A] = record();
        await refused(await report(id));
        expect(r.budget.pending().map((p) => p.id)).toEqual([id]);
        // once it is used, the same report settles
        r.nonces[owner.address] = 8n;
        expect((await report(id)).status).toBe(200);
      });

      it('answers 503 chain_unavailable, and keeps the reservation, when the nonce cannot be read', async () => {
        const id = await open();
        r.transactions[HASH_A] = record();
        const read = r.chain.nextNonce;
        r.chain.nextNonce = () =>
          Promise.reject(new ChainReadError('network', 'connection reset by the node'));
        const down = await report(id);
        expect(down.status).toBe(503);
        expect((await json(down))['reason']).toBe('chain_unavailable');
        expect(r.budget.pending().map((p) => p.id)).toEqual([id]);
        r.chain.nextNonce = read;
        expect((await report(id)).status).toBe(200);
      });

      it('lets one transaction settle one reservation: a second reservation cannot be settled with the same hash', async () => {
        const first = await open();
        const second = await open();
        r.transactions[HASH_A] = record();
        expect((await report(first)).status).toBe(200);
        await refused(await report(second));
        expect(r.budget.pending().map((p) => p.id)).toEqual([second]);
        expect(r.budget.snapshot()).toMatchObject({ spent: '23533417', count: 1 });
        // its own transaction does settle it
        r.transactions[HASH_B] = record({ hash: HASH_B });
        expect((await report(second, HASH_B)).status).toBe(200);
        expect(r.budget.snapshot()).toMatchObject({ reserved: '0', spent: '47066834', count: 2 });
      });
    });

    it('answers an unknown reservation 404, and forgets a settled one after an hour', async () => {
      expect((await report('0'.repeat(24))).status).toBe(404);
      const id = await open();
      r.transactions[HASH_A] = record();
      expect((await report(id)).status).toBe(200);
      r.clock.now += 3_700_000;
      const late = await report(id);
      expect(late.status).toBe(404);
      expect((await json(late))['reason']).toBe('reservation_unknown');
    });
  });

  it('is kept across a restart: the spend, the open reservation and the used challenge', async () => {
    const { challenged, body } = await journey(await unsigned({ nonce: 7 }));
    await r.state.flush();
    const reopened = await rig({ dir: r.dir });
    expect(reopened.budget.pending().map((p) => p.id)).toEqual([body!['reservationId']]);
    expect(reopened.state.data.challenges[challenged['challengeId']]!.used).toBe(true);
  });
});

describe('what the info says', () => {
  it('tells a client what to build, and never anything secret', async () => {
    const response = await root.request('/sponsor/info');
    const body = await json(response);
    expect(body['sponsor']).toBe(sponsor.address);
    expect(Object.keys(body['calls']).sort()).toEqual([
      'CIS-8.registerExternalKey',
      'CIS-8004.register',
      'CIS-8004.revoke',
      'CIS-8004.setAgentWallet',
      'CIS-8004.setMetadata',
    ]);
    expect(body['revoke']).toEqual({ entrypoint: 'CIS-8004.revoke', reason: PUBLIC_REVOKE_REASON });
    expect(JSON.stringify(body)).not.toContain(sponsor.privateKeyHex);
  });
});
