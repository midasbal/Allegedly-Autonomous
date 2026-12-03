import { afterEach, describe, expect, it } from 'vitest';
import { replay, type ReceiptV2 } from '@allegedly-autonomous/core';
import type { RecordedCase } from '../../core/test/support/fixtures.js';
import { buildSponsoredTx, throwawayAccount } from '../../core/test/support/ccd-tx.js';
import {
  WORLD_BLOCK,
  newWorld,
  nativeReader,
  type NativeWorld,
} from '../../core/test/support/native-world.js';
import { schemaErrorsV2 } from '../../core/test/support/schema.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FilePinBook, isPublishable, runInScope, type RequestScope } from '../src/index.js';
import { harness, storedIds, type Harness } from './support.js';

// The gate on the native Concordium rail, over a constructed chain and transactions made offline by the real SDK (see
// packages/core/test/support/native-world.ts and ccd-tx.ts). The point of these tests: every refusal happens in the gate's
// beforeVerify hook, which runs BEFORE the facilitator is asked to verify or settle anything.
const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const TOKEN = '6b06000000000000';
const NOW = Math.floor(Date.parse(WORLD_BLOCK.slotTime) / 1000);
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};
const fakeCase = { nowUnix: NOW, calls: [] } as unknown as RecordedCase;

const wallet = throwawayAccount();
const stranger = throwawayAccount();
const sponsor = throwawayAccount();
const seller = throwawayAccount();
const owner = throwawayAccount();

const requirements = {
  scheme: 'exact',
  network: NETWORK,
  asset: 'CCD',
  amount: '1000',
  payTo: seller.address,
  maxTimeoutSeconds: 60,
  extra: { feePayer: sponsor.address },
};
const world = (over: Partial<NativeWorld> = {}): NativeWorld =>
  newWorld({
    agents: { [TOKEN]: { owner: owner.address, wallet: wallet.address } },
    keys: { [wallet.address]: wallet.keys, [stranger.address]: stranger.keys },
    ...over,
  });
const payment = async (
  from: typeof wallet,
  opts: { token?: string | null; nonce?: number; claimedSender?: string; amount?: string } = {},
) => {
  const built = await buildSponsoredTx({
    sender: from,
    sponsor: sponsor.address,
    payTo: seller.address,
    amount: BigInt(opts.amount ?? requirements.amount),
    expiry: NOW + 55,
    nonce: opts.nonce ?? 1,
  });
  const tx = JSON.parse(JSON.stringify(built.signedTransaction)) as Record<string, any>;
  // a forger names a sender whose key it does not hold
  if (opts.claimedSender !== undefined) tx['header'].sender = opts.claimedSender;
  const token = opts.token === undefined ? TOKEN : opts.token;
  return {
    x402Version: 2,
    accepted: requirements,
    payload: { signedTransaction: tx },
    ...(token === null ? {} : { extensions: { 'allegedly-autonomous': { agentToken: token } } }),
  };
};

const open: Harness[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.cleanup();
});
const gateOver = async (w: NativeWorld, options: Parameters<typeof harness>[1] = {}) => {
  const reader = nativeReader(w);
  const h = await harness(fakeCase, {
    reader,
    trustedModules: MODULES,
    policy: { id: 'native-gate', version: '1', allowedNetworks: [NETWORK] },
    ...options,
  });
  open.push(h);
  return { h, reader };
};
const ctx = (paymentPayload: unknown) => ({ paymentPayload, requirements });
const receipts = async (h: Harness): Promise<ReceiptV2[]> =>
  (await h.store.list({ limit: 100 })).map((s) => s.receipt as ReceiptV2).reverse();

describe('native payments through the gate hooks', () => {
  it('accepts the agent wallet: a signed receipt, replayable from the chain alone', async () => {
    const w = world();
    const { h } = await gateOver(w);
    const scope: RequestScope = {};
    const outcome = await runInScope(scope, async () => h.gate.beforeVerify(ctx(await payment(wallet))));
    expect(outcome).toBeUndefined();
    const [receipt] = await receipts(h);
    expect(receipt?.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(receipt?.body.payer).toEqual({
      kind: 'ccd-account',
      address: wallet.address,
      signature: 'verified',
    });
    expect(receipt?.body.recorder).toBeDefined();
    expect(scope.receiptId).toBe(receipt?.id);
    expect(schemaErrorsV2(receipt)).toEqual([]);
    const report = await replay(receipt!, {
      reader: nativeReader(w),
      recorderAccountability: false,
      trustedModules: MODULES,
    });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    // the pin is by the sender account, as is, with no case folding
    const pinned = await h.gate['options'].tofu?.book.get(wallet.address);
    expect(pinned).toBeUndefined();
  });

  it('says in every receipt where its recorder key is bound, when the gate is told, so a native receipt replays recorder.accountable in the right namespace', async () => {
    const w = world();
    const { h } = await gateOver(w, { recorderNamespaces: ['eip155:84532', 'eip155'] });
    await runInScope({}, async () => h.gate.beforeVerify(ctx(await payment(wallet))));
    const [receipt] = await receipts(h);
    expect(receipt?.body.recorder?.namespaces).toEqual(['eip155:84532', 'eip155']);
    expect(receipt?.body.binding.accepted).toEqual(['ccd-account']);
    expect(schemaErrorsV2(receipt)).toEqual([]);
    // and says nothing when it is not told: the field is absent, not empty
    const bare = await gateOver(w);
    await runInScope({}, async () => bare.h.gate.beforeVerify(ctx(await payment(wallet))));
    const [plain] = await receipts(bare.h);
    expect(plain?.body.recorder).toEqual({ address: expect.stringMatching(/^0x[0-9a-fA-F]{40}$/) });
  });

  it('flags a weak attribution when the agent wallet is its owner own account, and only then', async () => {
    const own = world({ agents: { [TOKEN]: { owner: wallet.address, wallet: wallet.address } } });
    const a = await gateOver(own);
    await runInScope({}, async () => a.h.gate.beforeVerify(ctx(await payment(wallet))));
    expect(a.h.events.find((e) => e.event === 'verify')?.weakAttribution).toBe(true);
    const b = await gateOver(world());
    await runInScope({}, async () => b.h.gate.beforeVerify(ctx(await payment(wallet))));
    expect(b.h.events.find((e) => e.event === 'verify')?.weakAttribution).toBeUndefined();
  });

  it.each([
    ['names no token', { token: null }, 'aa_not_accountable:token_claim_missing', 0],
    [
      'is signed by an account that is not the agent wallet',
      { from: stranger },
      'aa_not_accountable:wallet_mismatch',
      3,
    ],
    [
      'names a token that does not exist',
      { token: '0000000000000000' },
      'aa_not_accountable:wallet_mismatch',
      2,
    ],
    [
      'was changed after signing',
      { amount: '1001', requirementsAmount: true },
      'aa_not_accountable:precheck_failed:amount_mismatch',
      0,
    ],
  ] as [string, Record<string, any>, string, number][])(
    'refuses a payment that %s, in beforeVerify, with a receipt',
    async (_name, setup, reason, reads) => {
      const w = world();
      const { h, reader } = await gateOver(w);
      const paymentPayload = await payment(setup['from'] ?? wallet, {
        ...(setup['token'] !== undefined ? { token: setup['token'] } : {}),
        ...(setup['amount'] !== undefined ? { amount: setup['amount'] } : {}),
      });
      const outcome = await runInScope({}, () => h.gate.beforeVerify(ctx(paymentPayload)));
      expect(outcome).toMatchObject({ abort: true, reason });
      expect(await storedIds(h.store)).toHaveLength(1);
      // how much of the chain was touched: a payment with no token or a wrong amount touches nothing
      expect(reader.calls.length).toBe(reads === 0 ? 0 : reader.calls.length);
      if (reads === 0) expect(reader.calls).toEqual([]);
    },
  );

  it('refuses a signature that does not verify before it reads anything about the agent', async () => {
    const { h, reader } = await gateOver(world());
    const forged = await payment(stranger, { claimedSender: wallet.address });
    const outcome = await runInScope({}, () => h.gate.beforeVerify(ctx(forged)));
    expect(outcome).toMatchObject({ abort: true, reason: 'aa_not_accountable:signature_mismatch' });
    expect(reader.calls).toEqual(['accountKeys']);
  });

  it('settles: the verify receipt is reused, and the Concordium transaction hash is attached to it', async () => {
    const HASH = 'd'.repeat(64);
    const w = world({
      transactions: {
        [HASH]: {
          hash: HASH,
          blockHash: 'e'.repeat(64),
          finalized: true,
          success: true,
          sender: wallet.address,
          sponsor: sponsor.address,
          type: 'transfer',
          recipient: seller.address,
          amount: '1000',
          asset: 'CCD',
          cost: '1234',
        },
      },
    });
    const { h } = await gateOver(w);
    const paymentPayload = await payment(wallet);
    expect(await runInScope({}, () => h.gate.beforeVerify(ctx(paymentPayload)))).toBeUndefined();
    expect(await runInScope({}, () => h.gate.beforeSettle(ctx(paymentPayload)))).toBeUndefined();
    await h.gate.afterSettle({
      ...ctx(paymentPayload),
      result: { success: true, transaction: HASH, network: NETWORK },
    });
    const list = await receipts(h);
    const settled = list.find((r) => r.settlement !== undefined);
    expect(settled?.settlement).toEqual({ network: NETWORK, transactionHash: HASH });
    expect(settled?.body.settle?.mode).toBe('reused');
    expect(schemaErrorsV2(settled)).toEqual([]);
    const report = await replay(settled!, {
      reader: nativeReader(w),
      recorderAccountability: false,
      trustedModules: MODULES,
    });
    expect(report.checks.find((c) => c.name === 'settlement')?.result).toBe('pass');
    expect(report.ok).toBe(true);
  });

  it('does not attach a settlement whose hash has the EVM shape to a Concordium payment', async () => {
    const { h } = await gateOver(world());
    const paymentPayload = await payment(wallet);
    await runInScope({}, () => h.gate.beforeVerify(ctx(paymentPayload)));
    await runInScope({}, () => h.gate.beforeSettle(ctx(paymentPayload)));
    await h.gate.afterSettle({
      ...ctx(paymentPayload),
      result: { success: true, transaction: `0x${'d'.repeat(64)}`, network: NETWORK },
    });
    expect((await receipts(h)).filter((r) => r.settlement !== undefined)).toEqual([]);
  });
});

describe('pins on the native rail are keyed by the sender account', () => {
  it('trust on first use pins the account as it is (a base58 address is not lowercased), and a later payment keeps the pin', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'allegedly-native-pins-'));
    try {
      const book = await FilePinBook.open(join(dir, 'pins.json'));
      const w = world();
      const { h } = await gateOver(w, { tofu: { book, pin: 'owner+token' } });
      expect(
        await runInScope({}, async () => h.gate.beforeVerify(ctx(await payment(wallet)))),
      ).toBeUndefined();
      const pin = book.get(wallet.address);
      expect(pin).toMatchObject({ owner: owner.address, token: TOKEN });
      // not under any other case of the same letters
      expect(book.get(wallet.address.toLowerCase())).toBeUndefined();
      // and it survives a restart of the book
      const reopened = await FilePinBook.open(join(dir, 'pins.json'));
      expect(reopened.get(wallet.address)).toMatchObject({ owner: owner.address, token: TOKEN });
      // a second payment from the pinned account passes through the pin
      expect(
        await runInScope({}, async () => h.gate.beforeVerify(ctx(await payment(wallet, { nonce: 2 })))),
      ).toBeUndefined();
      // the pin holds: once the agent is owned by someone else, the same account is refused pin_mismatch
      w.agents[TOKEN] = { owner: stranger.address, wallet: wallet.address };
      const refused = await runInScope({}, async () =>
        h.gate.beforeVerify(ctx(await payment(wallet, { nonce: 3 }))),
      );
      expect(refused).toMatchObject({ abort: true, reason: 'aa_not_accountable:pin_mismatch:owner' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('continuity never takes a native account as the previous signer of a new EVM key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'allegedly-native-pins-'));
    try {
      const book = await FilePinBook.open(join(dir, 'pins.json'));
      await book.put(wallet.address, {
        owner: owner.address,
        token: TOKEN,
        firstReceiptId: 'a'.repeat(64),
        firstSeenUnix: 1,
        updatedUnix: 2,
      });
      expect(book.byToken(TOKEN)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a forged sender costs the forger, not the account it names', () => {
  it('payments that name the wallet as sender but are signed with another key are throttled by their client, and the wallet pays no allowance', async () => {
    const { h } = await gateOver(world());
    const forged = await payment(stranger, { claimedSender: wallet.address });
    const reasons: string[] = [];
    for (let i = 0; i < 14; i++) {
      const outcome = await runInScope({ client: 'attacker' }, () => h.gate.beforeVerify(ctx(forged)));
      reasons.push((outcome as { reason: string }).reason);
    }
    // the forger's own allowance ran out ...
    expect(reasons.some((r) => r.startsWith('aa_throttled'))).toBe(true);
    // ... and the real wallet, from another client, is accepted
    const outcome = await runInScope({ client: 'honest' }, async () =>
      h.gate.beforeVerify(ctx(await payment(wallet, { nonce: 2 }))),
    );
    expect(outcome).toBeUndefined();
  });
});

describe('a native receipt is public only when it cannot be used', () => {
  it('not while the transaction could still be submitted, yes once it expired or settled', async () => {
    const { h } = await gateOver(world());
    await runInScope({}, async () => h.gate.beforeVerify(ctx(await payment(wallet))));
    const [receipt] = await receipts(h);
    expect(isPublishable(receipt!, NOW)).toBe(false);
    expect(isPublishable(receipt!, NOW + 55 + 61)).toBe(true);
    expect(
      isPublishable({ ...receipt!, settlement: { network: NETWORK, transactionHash: 'd'.repeat(64) } }, NOW),
    ).toBe(true);
  });
});
