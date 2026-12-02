import { afterEach, describe, expect, it } from 'vitest';
import {
  ERC6492_MAGIC,
  replay,
  verifyRecorderSignature,
  type AnyReceipt,
  type BlockInfo,
  type ReceiptV2,
} from '@allegedly-autonomous/core';
import type { RecordedCase } from '../../core/test/support/fixtures.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';
import { schemaErrors } from '../../core/test/support/schema.js';
import { FilePinBook, FileReceiptStore, runInScope, type RequestScope } from '../src/index.js';
import {
  CountingReader,
  ScriptedReader,
  harness,
  hookContext,
  loadCase,
  loadCases,
  NAMESPACE_MODE,
  recordedBlock,
  recorder,
  storedIds,
  tempDir,
  testPolicy,
  type Harness,
} from './support.js';

const open: Harness[] = [];
const track = async (h: Promise<Harness>): Promise<Harness> => {
  const made = await h;
  open.push(made);
  return made;
};
afterEach(async () => {
  while (open.length > 0) await open.pop()!.cleanup();
});

const payerOf = (c: RecordedCase): string =>
  (c.paymentPayload as { payload: { authorization: { from: string } } }).payload.authorization.from;

/** Every stored receipt replays offline from the recorded responses, and is signed by the gate's recorder. */
async function expectReplayable(h: Harness, c: RecordedCase): Promise<AnyReceipt[]> {
  const stored = (await h.store.list({ limit: 100 })).map((s) => s.receipt).reverse();
  for (const receipt of stored) {
    expect(schemaErrors(receipt)).toEqual([]);
    expect(await verifyRecorderSignature(receipt)).toMatchObject({ present: true, ok: true });
    expect(receipt.body.recorder?.address).toBe(recorder.address);
    const report = await replay(receipt, {
      reader: new RecordedChainReader(c.calls),
      recorderAccountability: false,
    });
    expect(report.checks.filter((check) => check.result === 'fail')).toEqual([]);
  }
  return stored;
}

describe('before verify: every verdict gets a signed, replayable receipt', () => {
  const expectedAbort = (c: RecordedCase): string | undefined => {
    if (c.expectReason === 'accountable') return undefined;
    const suffix =
      c.expectReason === 'pin_mismatch' ? `:${c.policy.pin?.expectedOwner ? 'owner' : 'token'}` : '';
    return `aa_not_accountable:${c.expectReason}${suffix}`;
  };

  describe.each(loadCases().map((c) => [c.name, c] as const))('%s', (_name, c) => {
    it('gives the expected answer, stores one receipt, and puts its id in the request scope', async () => {
      const h = await track(harness(c, c.policy.pin ? { staticPins: { [payerOf(c)]: c.policy.pin } } : {}));
      const scope: RequestScope = {};
      const outcome = await runInScope(scope, () => h.gate.beforeVerify(hookContext(c)));
      const ids = await storedIds(h.store);
      expect(ids).toHaveLength(1);
      expect(scope.receiptId).toBe(ids[0]);
      const expected = expectedAbort(c);
      if (expected === undefined) expect(outcome).toBeUndefined();
      else expect(outcome).toMatchObject({ abort: true, reason: expected });
      const [receipt] = await expectReplayable(h, c);
      expect(receipt?.body.verdict.reason).toBe(c.expectReason);
      expect(receipt?.body.settle).toBeUndefined();
    });
  });
});

describe('before verify: findings that need no chain read', () => {
  const accountable = loadCase('accountable');
  const validBefore = Number(
    (accountable.paymentPayload as { payload: { authorization: { validBefore: string } } }).payload
      .authorization.validBefore,
  );

  it('an expired authorization is refused without any chain read', async () => {
    const reader = new CountingReader(new RecordedChainReader(accountable.calls));
    const h = await track(harness(accountable, { reader, now: () => (validBefore + 30) * 1000 }));
    const outcome = await h.gate.beforeVerify(hookContext(accountable));
    expect(outcome).toMatchObject({ abort: true, reason: 'aa_not_accountable:precheck_failed:expired' });
    expect(reader.count).toBe(0);
    expect((await h.store.list({ limit: 5 }))[0]?.receipt.body.verdict).toEqual({
      decision: 'refuse',
      reason: 'precheck_failed',
      detail: 'expired',
    });
  });

  it('an ERC-6492 wrapped signature is refused as unsupported without any chain read', async () => {
    const reader = new CountingReader(new RecordedChainReader(accountable.calls));
    const h = await track(harness(accountable, { reader }));
    const payload = structuredClone(accountable.paymentPayload) as { payload: { signature: string } };
    payload.payload.signature = `0x${'ab'.repeat(100)}${ERC6492_MAGIC}`;
    const outcome = await h.gate.beforeVerify({
      paymentPayload: payload,
      requirements: accountable.requirements,
    });
    expect(outcome).toMatchObject({
      abort: true,
      reason: 'aa_not_accountable:unsupported_signature:erc6492',
    });
    expect(reader.count).toBe(0);
  });

  it('a payload whose signature is not by the stated payer is refused as a signature mismatch', async () => {
    const reader = new CountingReader(new RecordedChainReader(accountable.calls));
    const h = await track(harness(accountable, { reader }));
    const payload = structuredClone(accountable.paymentPayload) as {
      payload: { authorization: { from: string } };
    };
    payload.payload.authorization.from = '0x000000000000000000000000000000000000dEaD';
    const outcome = await h.gate.beforeVerify({
      paymentPayload: payload,
      requirements: accountable.requirements,
    });
    expect(outcome).toMatchObject({ abort: true, reason: 'aa_not_accountable:signature_mismatch' });
    expect(reader.count).toBe(0);
  });

  it.each([[null], ['x'], [[]], [{ payload: 1 }], [{ payload: { authorization: 'x', signature: 3 } }]])(
    'a hostile payload %j is refused, with a receipt, and the chain is never read',
    async (payload) => {
      const reader = new CountingReader(new RecordedChainReader(accountable.calls));
      const h = await track(harness(accountable, { reader }));
      const outcome = await h.gate.beforeVerify({
        paymentPayload: payload,
        requirements: accountable.requirements,
      });
      expect(outcome).toMatchObject({ abort: true });
      expect(reader.count).toBe(0);
      expect(await storedIds(h.store)).toHaveLength(1);
    },
  );

  it('a chain that cannot be read refuses with chain_read_failed and a receipt', async () => {
    const h = await track(harness(accountable, { reader: new RecordedChainReader([]) }));
    const outcome = await h.gate.beforeVerify(hookContext(accountable));
    expect(outcome).toMatchObject({
      abort: true,
      reason: 'aa_not_accountable:chain_read_failed:block_unavailable',
    });
    expect((await h.store.list({ limit: 5 }))[0]?.receipt.body.verdict).toMatchObject({
      reason: 'chain_read_failed',
    });
  });

  it('unusable seller requirements are refused as unavailable, not as a finding about the payer', async () => {
    const h = await track(harness(accountable));
    const outcome = await h.gate.beforeVerify({
      paymentPayload: accountable.paymentPayload,
      requirements: 7,
    });
    expect(outcome).toMatchObject({ abort: true, reason: 'aa_unavailable:requirements' });
    expect(await storedIds(h.store)).toHaveLength(0);
  });
});

describe('before verify: throttling never touches the chain', () => {
  const accountable = loadCase('accountable');
  const revoked = loadCase('key-revoked');
  const tight = { capacity: 1, refillPerSecond: 0.001, maxKeys: 100 };

  it('refuses a payer over its allowance with rate_limited, a receipt, and no chain read', async () => {
    const reader = new CountingReader(new RecordedChainReader(accountable.calls));
    const h = await track(harness(accountable, { reader, limits: { payer: tight } }));
    expect(await h.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
    const before = reader.count;

    const scope: RequestScope = {};
    const second = await runInScope(scope, () => h.gate.beforeVerify(hookContext(accountable)));
    expect(second).toMatchObject({ abort: true, reason: 'aa_throttled:payer' });
    expect(reader.count).toBe(before);
    expect(scope.throttle).toMatchObject({ detail: 'payer' });
    expect(scope.throttle?.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    const throttled = (await h.store.list({ limit: 5 }))[0]!.receipt;
    expect(throttled.body.verdict).toEqual({ decision: 'refuse', reason: 'rate_limited', detail: 'payer' });
    expect(throttled.body.chain).toBeNull();
    expect(scope.receiptId).toBe(throttled.id);
    expect(schemaErrors(throttled)).toEqual([]);
    const report = await replay(throttled, {
      reader: new RecordedChainReader([]),
      recorderAccountability: false,
    });
    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'chain')?.result).toBe('skip');
  });

  it('writes at most one throttle receipt per payer per window, so a flood cannot fill the store', async () => {
    const reader = new CountingReader(new RecordedChainReader(accountable.calls));
    const h = await track(harness(accountable, { reader, limits: { payer: tight } }));
    await h.gate.beforeVerify(hookContext(accountable));
    const before = reader.count;
    const outcomes = [];
    for (let i = 0; i < 25; i++) outcomes.push(await h.gate.beforeVerify(hookContext(accountable)));
    expect(outcomes.every((o) => o && 'reason' in o && o.reason === 'aa_throttled:payer')).toBe(true);
    expect(reader.count).toBe(before);
    expect(await storedIds(h.store)).toHaveLength(2); // the accepted payment and one throttle receipt
  });

  it('throttles a client over its allowance before parsing anything, with no receipt', async () => {
    const reader = new CountingReader(new RecordedChainReader(accountable.calls));
    const h = await track(
      harness(accountable, { reader, limits: { client: tight, payer: { ...tight, capacity: 50 } } }),
    );
    const first: RequestScope = { client: '203.0.113.9' };
    expect(await runInScope(first, () => h.gate.beforeVerify(hookContext(accountable)))).toBeUndefined();
    const before = reader.count;
    const scope: RequestScope = { client: '203.0.113.9' };
    const out = await runInScope(scope, () => h.gate.beforeVerify(hookContext(accountable)));
    expect(out).toMatchObject({ abort: true, reason: 'aa_throttled:client' });
    expect(scope.throttle?.detail).toBe('client');
    expect(scope.receiptId).toBeUndefined();
    expect(reader.count).toBe(before);
    expect(await storedIds(h.store)).toHaveLength(1);
    // another client is unaffected
    const other: RequestScope = { client: '203.0.113.10' };
    expect(await runInScope(other, () => h.gate.beforeVerify(hookContext(accountable)))).toBeUndefined();
  });

  it('does not charge a client twice when the web layer already admitted it', async () => {
    const h = await track(
      harness(accountable, { limits: { client: tight, payer: { ...tight, capacity: 50 } } }),
    );
    expect(h.gate.admitClient('198.51.100.1').ok).toBe(true);
    const scope: RequestScope = { client: '198.51.100.1', clientAdmitted: true };
    expect(await runInScope(scope, () => h.gate.beforeVerify(hookContext(accountable)))).toBeUndefined();
  });

  it('turns a payment away when the chain-read cap is full, and reads the chain for no one else', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    const inner = new RecordedChainReader(accountable.calls);
    const reader = new CountingReader({
      genesisHash: async () => {
        await hold;
        return inner.genesisHash();
      },
      finalizedBlock: () => inner.finalizedBlock(),
      blockInfo: (hash) => inner.blockInfo(hash),
      moduleRefAt: (...a) => inner.moduleRefAt(...a),
      encodeParameter: (a) => inner.encodeParameter(a),
      invoke: (a) => inner.invoke(a),
      decodeReturn: (a) => inner.decodeReturn(a),
    });
    const h = await track(harness(accountable, { reader, limits: { maxConcurrentResolves: 1 } }));
    const slow = h.gate.beforeVerify(hookContext(accountable));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const before = reader.count;
    const scope: RequestScope = {};
    const turnedAway = await runInScope(scope, () => h.gate.beforeVerify(hookContext(revoked)));
    expect(turnedAway).toMatchObject({ abort: true, reason: 'aa_throttled:capacity' });
    expect(scope.throttle?.detail).toBe('capacity');
    expect(reader.count).toBe(before);
    release();
    expect(await slow).toBeUndefined();
    // the slot is free again
    expect(await h.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
  });
});

describe('trust on first use', () => {
  const accountable = loadCase('accountable');
  const payer = payerOf(accountable);

  it('pins the first accepted owner, persists it, and enforces it on later payments', async () => {
    const h = await track(harness(accountable));
    const book = await FilePinBook.open(`${h.dir}/pins.json`);
    const withBook = await track(harness(accountable, { tofu: { book } }));
    expect(await withBook.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
    const pinned = book.get(payer);
    expect(pinned).toMatchObject({ token: expect.stringMatching(/^[0-9a-f]{16}$/) });
    const first = (await withBook.store.list({ limit: 1 }))[0]!.receipt;
    expect(pinned?.firstReceiptId).toBe(first.id);

    // the pin survives a restart
    const reopened = await FilePinBook.open(`${h.dir}/pins.json`);
    expect(reopened.get(payer)).toEqual(pinned);

    // a later payment is accepted under the pin, and the pin is recorded in the receipt
    const again = await track(harness(accountable, { tofu: { book: reopened } }));
    expect(await again.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
    const second = (await again.store.list({ limit: 1 }))[0]!.receipt;
    expect(second.body.pin).toEqual({ result: 'pass' });
    expect(second.body.policy.pin).toEqual({ expectedOwner: pinned?.owner });
  });

  it('refuses a silent owner swap with pin_mismatch, and explains it with the earlier token', async () => {
    const h = await track(harness(accountable));
    const book = await FilePinBook.open(`${h.dir}/pins.json`);
    // The payer was first seen under a different owner than the one the registry reports now.
    await book.put(payer, {
      owner: '3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV',
      token: '0101010101010101',
      firstReceiptId: 'a'.repeat(64),
      firstSeenUnix: 1,
      updatedUnix: 1,
    });
    const swapped = await track(harness(accountable, { tofu: { book } }));
    const outcome = await swapped.gate.beforeVerify(hookContext(accountable));
    expect(outcome).toMatchObject({ abort: true, reason: 'aa_not_accountable:pin_mismatch:owner' });
    const receipt = (await swapped.store.list({ limit: 1 }))[0]!.receipt;
    expect(receipt.body.verdict).toMatchObject({ reason: 'pin_mismatch', detail: { field: 'owner' } });
    expect(receipt.body.pin).toMatchObject({ result: 'fail', field: 'owner' });
    // the pin was not overwritten by the refused payment
    expect(book.get(payer)?.owner).toBe('3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV');
  });

  it('by default pins the owner only, so an owner who registers a new agent is still accepted', async () => {
    const h = await track(harness(accountable));
    const book = await FilePinBook.open(`${h.dir}/pins.json`);
    const owner = JSON.parse(
      JSON.stringify(
        await (async () => {
          const probe = await track(harness(accountable, { tofu: { book } }));
          await probe.gate.beforeVerify(hookContext(accountable));
          return book.get(payer);
        })(),
      ),
    );
    await book.put(payer, { ...owner, token: '0202020202020202' });
    const next = await track(harness(accountable, { tofu: { book } }));
    expect(await next.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
    expect(book.get(payer)?.token).toBe(owner.token); // the latest accepted token is tracked
  });

  it('with owner+token pinning, a new token for the same owner is refused', async () => {
    const h = await track(harness(accountable));
    const book = await FilePinBook.open(`${h.dir}/pins.json`);
    await track(harness(accountable, { tofu: { book } })).then((p) =>
      p.gate.beforeVerify(hookContext(accountable)),
    );
    const pinned = book.get(payer)!;
    await book.put(payer, { ...pinned, token: '0202020202020202' });
    const strict = await track(harness(accountable, { tofu: { book, pin: 'owner+token' } }));
    expect(await strict.gate.beforeVerify(hookContext(accountable))).toMatchObject({
      abort: true,
      reason: 'aa_not_accountable:pin_mismatch:token',
    });
  });

  it('a static pin wins over trust on first use, and does not touch the pin book', async () => {
    const h = await track(harness(accountable));
    const book = await FilePinBook.open(`${h.dir}/pins.json`);
    const pinned = await track(
      harness(accountable, {
        tofu: { book },
        staticPins: { [payer]: { expectedOwner: '3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV' } },
      }),
    );
    expect(await pinned.gate.beforeVerify(hookContext(accountable))).toMatchObject({
      reason: 'aa_not_accountable:pin_mismatch:owner',
    });
    expect(book.get(payer)).toBeUndefined();
  });

  it('fails closed when the pin cannot be saved', async () => {
    const temp = tempDir();
    try {
      const book = await FilePinBook.open(`${temp.dir}/pins.json`);
      const broken = {
        get: () => undefined,
        byToken: () => undefined,
        put: () => Promise.reject(new Error('disk full')),
      };
      void book;
      const h = await track(harness(accountable, { tofu: { book: broken } }));
      expect(await h.gate.beforeVerify(hookContext(accountable))).toMatchObject({
        abort: true,
        reason: 'aa_unavailable:pins',
      });
    } finally {
      temp.cleanup();
    }
  });
});

describe('before settle: the recheck', () => {
  const accountable = loadCase('accountable');
  const pinOwner = loadCase('pin-mismatch-owner');
  const pinToken = loadCase('pin-mismatch-token');
  const ok = { success: true, transaction: `0x${'11'.repeat(32)}`, network: 'eip155:84532' };

  it('reuses the verify result when the finalized block has not moved, and attaches the settlement', async () => {
    const h = await track(harness(accountable));
    expect(await h.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
    const [verifyReceipt] = (await h.store.list({ limit: 1 })).map((s) => s.receipt);

    const scope: RequestScope = {};
    expect(await runInScope(scope, () => h.gate.beforeSettle(hookContext(accountable)))).toBeUndefined();
    const settleReceipt = (await h.store.list({ limit: 1 }))[0]!.receipt;
    expect(settleReceipt.id).not.toBe(verifyReceipt!.id);
    expect(scope.receiptId).toBe(settleReceipt.id);
    expect(settleReceipt.body.settle).toEqual({ mode: 'reused', verifyReceiptId: verifyReceipt!.id });
    expect(settleReceipt.body.chain?.block.hash).toBe(verifyReceipt!.body.chain?.block.hash);
    expect(settleReceipt.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });

    await h.gate.afterSettle({ ...hookContext(accountable), result: ok });
    const stored = (await h.store.get(settleReceipt.id))!.receipt;
    expect(stored.settlement).toEqual({ network: 'eip155:84532', transactionHash: ok.transaction });
    expect(stored.id).toBe(settleReceipt.id); // the addendum is outside the id
    expect((await h.store.get(verifyReceipt!.id))!.receipt.settlement).toBeUndefined();
    expect(h.events.map((e) => e.event)).toEqual(['verify', 'settle', 'settled']);
    expect(h.events.find((e) => e.event === 'settle')?.mode).toBe('reused');
    await expectReplayable(h, accountable);
  });

  it('reads the registries again when the block has moved, and accepts when nothing changed', async () => {
    const blocks: BlockInfo[] = [recordedBlock(pinOwner), recordedBlock(pinToken)];
    expect(blocks[0]!.hash).not.toBe(blocks[1]!.hash);
    const reader = new CountingReader(new ScriptedReader([...pinOwner.calls, ...pinToken.calls], blocks));
    const h = await track(harness(pinOwner, { reader }));
    expect(await h.gate.beforeVerify(hookContext(pinOwner))).toBeUndefined();
    expect(await h.gate.beforeSettle(hookContext(pinOwner))).toBeUndefined();
    const [verify, settle] = (await h.store.list({ limit: 2 })).map((s) => s.receipt as ReceiptV2).reverse();
    expect(settle!.body.settle).toEqual({ mode: 'reread', verifyReceiptId: verify!.id });
    expect(settle!.body.chain?.block.hash).toBe(blocks[1]!.hash);
    expect(settle!.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    // the recheck pins the owner and token seen at verify, and says so in the receipt
    expect(settle!.body.policy.pin).toEqual({
      expectedOwner: verify!.body.decoded?.selected?.keyOwner,
      expectedToken: verify!.body.decoded?.selected?.tokenId,
    });
    // both reads, once for each namespace the policy accepts
    expect(settle!.body.reads.map((r) => r.id)).toEqual(
      Array.from({ length: settle!.body.binding.accepted.length }, () => [
        'ownerOfKey',
        'agentByExternalReference',
      ]).flat(),
    );
    expect(settle!.body.binding.accepted).toEqual(
      NAMESPACE_MODE === 'default' ? ['eip155:84532', 'eip155'] : ['eip155'],
    );
    const report = await replay(settle!, {
      reader: new ScriptedReader([...pinOwner.calls, ...pinToken.calls], blocks),
      recorderAccountability: false,
    });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
  });

  it('refuses to settle a payment that was never verified here, or whose verification has expired', async () => {
    const h = await track(harness(accountable));
    expect(await h.gate.beforeSettle(hookContext(accountable))).toMatchObject({
      abort: true,
      reason: 'aa_unavailable:no_verify_record',
    });
    let clock = accountable.nowUnix * 1000;
    const timed = await track(harness(accountable, { now: () => clock, pendingTtlSeconds: 60 }));
    expect(await timed.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
    clock += 61_000;
    expect(await timed.gate.beforeSettle(hookContext(accountable))).toMatchObject({
      reason: 'aa_unavailable:no_verify_record',
    });
  });

  it('refuses to settle when the receipt cannot be stored', async () => {
    const temp = tempDir();
    try {
      // a store with room for the verify receipt but not for the settle receipt that follows it
      const probe = await track(harness(accountable));
      await probe.gate.beforeVerify(hookContext(accountable));
      const verifyBytes = JSON.stringify((await probe.store.list({ limit: 1 }))[0]!.receipt).length;
      const store = await FileReceiptStore.open({ dir: `${temp.dir}/s`, maxBytes: verifyBytes + 200 });
      const { AccountabilityGate } = await import('../src/index.js');
      const gate = new AccountabilityGate({
        reader: new RecordedChainReader(accountable.calls),
        recorder,
        store,
        now: () => accountable.nowUnix * 1000,
        policy: testPolicy,
      });
      expect(await gate.beforeVerify(hookContext(accountable))).toBeUndefined();
      expect(await gate.beforeSettle(hookContext(accountable))).toMatchObject({
        abort: true,
        reason: 'aa_unavailable:store',
      });
      await store.close();
    } finally {
      temp.cleanup();
    }
  });

  it('refuses to accept a payment when the verify receipt cannot be stored', async () => {
    const temp = tempDir();
    try {
      const store = await FileReceiptStore.open({ dir: `${temp.dir}/s`, maxBytes: 100 });
      const { AccountabilityGate } = await import('../src/index.js');
      const gate = new AccountabilityGate({
        reader: new RecordedChainReader(accountable.calls),
        recorder,
        store,
        now: () => accountable.nowUnix * 1000,
        policy: testPolicy,
      });
      expect(await gate.beforeVerify(hookContext(accountable))).toMatchObject({
        abort: true,
        reason: 'aa_unavailable:store',
      });
      expect(await store.list({ limit: 5 })).toEqual([]);
      await store.close();
    } finally {
      temp.cleanup();
    }
  });

  it('ignores a settlement result that is not a success or is malformed, and forgets the payment', async () => {
    const h = await track(harness(accountable));
    await h.gate.beforeVerify(hookContext(accountable));
    await h.gate.beforeSettle(hookContext(accountable));
    await h.gate.afterSettle({
      ...hookContext(accountable),
      result: { success: true, transaction: '0x12', network: 'eip155:84532' },
    });
    const id = (await h.store.list({ limit: 1 }))[0]!.receipt.id;
    expect((await h.store.get(id))!.receipt.settlement).toBeUndefined();
    expect(h.events.some((e) => e.event === 'unavailable' && e.reason === 'settlement_shape')).toBe(true);
    // a second settle for the same payment has no record
    expect(await h.gate.beforeSettle(hookContext(accountable))).toMatchObject({
      reason: 'aa_unavailable:no_verify_record',
    });
  });

  it('forgets a payment whose settlement failed', async () => {
    const h = await track(harness(accountable));
    await h.gate.beforeVerify(hookContext(accountable));
    await h.gate.settleFailed(hookContext(accountable));
    expect(await h.gate.beforeSettle(hookContext(accountable))).toMatchObject({
      reason: 'aa_unavailable:no_verify_record',
    });
  });
});

describe('logging', () => {
  it('events carry ids, reasons and timings, and never payment data or keys', async () => {
    const accountable = loadCase('accountable');
    const h = await track(harness(accountable));
    await h.gate.beforeVerify(hookContext(accountable));
    await h.gate.beforeSettle(hookContext(accountable));
    const text = JSON.stringify(h.events);
    const payload = accountable.paymentPayload as {
      payload: { signature: string; authorization: { nonce: string } };
    };
    expect(text).not.toContain(payload.payload.signature);
    expect(text).not.toContain(payload.payload.authorization.nonce);
    expect(h.events.every((e) => typeof e.ms === 'number')).toBe(true);
    expect(Object.keys(h.events[0]!).sort()).toEqual(
      ['blockHeight', 'decision', 'event', 'ms', 'payer', 'reason', 'receiptId'].sort(),
    );
  });

  it('an unexpected error inside a hook refuses the payment as unavailable, at verify and at settle', async () => {
    const accountable = loadCase('accountable');
    let broken = true;
    const h = await track(
      harness(accountable, {
        now: () => {
          if (broken) throw new Error('clock exploded');
          return accountable.nowUnix * 1000;
        },
      }),
    );
    expect(await h.gate.beforeVerify(hookContext(accountable))).toMatchObject({
      abort: true,
      reason: 'aa_unavailable:internal',
    });
    // now let one payment through verify, and break the clock before its settle step
    broken = false;
    expect(await h.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
    broken = true;
    expect(await h.gate.beforeSettle(hookContext(accountable))).toMatchObject({
      abort: true,
      reason: 'aa_unavailable:internal',
    });
    broken = false;
    // the payment was forgotten, so it cannot be settled later
    expect(await h.gate.beforeSettle(hookContext(accountable))).toMatchObject({
      reason: 'aa_unavailable:no_verify_record',
    });
    expect(h.events.filter((e) => e.event === 'unavailable').map((e) => e.reason)).toEqual([
      'internal',
      'internal',
      'no_verify_record',
    ]);
  });

  it('a throwing logger cannot change a verdict', async () => {
    const accountable = loadCase('accountable');
    const h = await track(
      harness(accountable, {
        log: () => {
          throw new Error('logger down');
        },
      }),
    );
    expect(await h.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
  });
});
