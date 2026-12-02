// Regression tests for the problems an independent review found in the gate: a store that strangers could fill,
// a pin book that lost updates, a pending table that evicted honest payments, and an admission order that charged
// a payer for a payment the capacity cap turned away.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { finalizeReceipt, type AnyReceipt, type Receipt } from '@allegedly-autonomous/core';
import { loadRecordedCase } from '../../core/test/support/fixtures.js';
import { receiptFor } from '../../core/test/support/receipts.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';
import {
  AccountabilityGate,
  FilePinBook,
  FileReceiptStore,
  StoreFullError,
  runInScope,
  type RequestScope,
} from '../src/index.js';
import {
  ScriptedReader,
  harness,
  hookContext,
  legacyPolicy,
  recordedBlock,
  recorder,
  tempDir,
  type Harness,
} from './support.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});
const dirOf = (): string => {
  const t = tempDir();
  cleanups.push(t.cleanup);
  return t.dir;
};
const keep = async (h: Promise<Harness>): Promise<Harness> => {
  const made = await h;
  cleanups.push(() => made.cleanup());
  return made;
};
const openStore = async (dir: string, maxBytes?: number): Promise<FileReceiptStore> => {
  const store = await FileReceiptStore.open({ dir, ...(maxBytes ? { maxBytes } : {}) });
  cleanups.push(() => store.close());
  return store;
};

/** Distinct receipts of about the same size: the same body with a different observation time. */
async function distinct(n: number): Promise<Receipt[]> {
  const base = await receiptFor(loadRecordedCase('accountable'));
  return Promise.all(
    Array.from({ length: n }, (_, i) =>
      finalizeReceipt(
        { ...base.body, observedAtUnix: String(1_000_000 + i), recorder: { address: recorder.address } },
        { recorder },
      ),
    ),
  );
}
const lineBytes = (r: AnyReceipt): number => JSON.stringify({ t: 1, kind: 'receipt', receipt: r }).length + 1;

describe('the receipt store cannot be filled by strangers', () => {
  it('turns away refusals at three quarters full, and still takes accepted payments up to the cap', async () => {
    const receipts = await distinct(6);
    const size = lineBytes(receipts[0]!);
    const store = await openStore(join(dirOf(), 's'), Math.floor(size * 4.3));
    for (let i = 0; i < 3; i++) await store.appendReceipt(receipts[i]!, i, { lowPriority: true });
    await expect(store.appendReceipt(receipts[3]!, 3, { lowPriority: true })).rejects.toBeInstanceOf(
      StoreFullError,
    );
    await store.appendReceipt(receipts[3]!, 3);
    await store.appendReceipt(receipts[4]!, 4).catch(() => undefined);
    await expect(store.appendReceipt(receipts[5]!, 5)).rejects.toBeInstanceOf(StoreFullError);
    expect((await store.list({ limit: 10 })).length).toBeGreaterThanOrEqual(4);
  });

  it('does not let appends pile up in memory behind a slow disk', async () => {
    const receipts = await distinct(400);
    const store = await openStore(join(dirOf(), 's'));
    const results = await Promise.allSettled(receipts.map((r, i) => store.appendReceipt(r, i)));
    expect(results.some((r) => r.status === 'rejected' && r.reason instanceof StoreFullError)).toBe(true);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThan(0);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeLessThan(400);
  });

  it('stops taking writes after a disk write fails, instead of serving receipts from wrong offsets', async () => {
    const [first, second] = await distinct(2);
    const dir = join(dirOf(), 's');
    const store = await FileReceiptStore.open({ dir });
    await store.appendReceipt(first!, 1);
    await store.close(); // the handle is gone, so the next write fails like a failed disk
    await expect(store.appendReceipt(second!, 2)).rejects.toBeDefined();
    await expect(store.appendReceipt(second!, 3)).rejects.toThrow('failed earlier');
  });

  it('a gate refuses a payment it cannot record a receipt for, but names the real reason', async () => {
    const accountable = loadRecordedCase('accountable');
    const revoked = loadRecordedCase('key-revoked');
    const probe = await keep(harness(accountable));
    await probe.gate.beforeVerify(hookContext(accountable));
    const bytes = lineBytes((await probe.store.list({ limit: 1 }))[0]!.receipt);

    // room for one accepted receipt, and no room for a refusal (refusals only get three quarters)
    const store = await openStore(join(dirOf(), 's'), bytes + 400);
    const events: string[] = [];
    const gate = new AccountabilityGate({
      reader: new RecordedChainReader([...revoked.calls]),
      recorder,
      store,
      now: () => revoked.nowUnix * 1000,
      policy: legacyPolicy,
      log: (e) => void events.push(e.event + ':' + (e.reason ?? '')),
    });
    const scope: RequestScope = {};
    const out = await runInScope(scope, () => gate.beforeVerify(hookContext(revoked)));
    expect(out).toMatchObject({ abort: true, reason: 'aa_not_accountable:key_revoked' });
    expect(scope.receiptId).toBeUndefined();
    expect(events).toContain('unavailable:store');

    // an accepted payment is still recorded, because refusals could not use up its room
    const open = new AccountabilityGate({
      reader: new RecordedChainReader(accountable.calls),
      recorder,
      store,
      now: () => accountable.nowUnix * 1000,
      policy: legacyPolicy,
    });
    expect(await open.beforeVerify(hookContext(accountable))).toBeUndefined();
  });
});

describe('refusals that cost a stranger nothing get only a small receipt budget', () => {
  it('writes the first few receipts for a client, then refuses without one', async () => {
    const accountable = loadRecordedCase('accountable');
    const validBefore = Number(
      (accountable.paymentPayload as { payload: { authorization: { validBefore: string } } }).payload
        .authorization.validBefore,
    );
    let clock = (validBefore + 30) * 1000; // every payment is expired, so every refusal is a pre-check refusal
    const h = await keep(harness(accountable, { now: () => clock }));
    const scopes: RequestScope[] = [];
    for (let i = 0; i < 9; i++) {
      clock += 1000;
      const scope: RequestScope = { client: '198.51.100.20' };
      scopes.push(scope);
      const out = await runInScope(scope, () => h.gate.beforeVerify(hookContext(accountable)));
      expect(out).toMatchObject({ abort: true, reason: 'aa_not_accountable:precheck_failed:expired' });
    }
    expect(scopes.filter((s) => s.receiptId !== undefined).length).toBe(5);
    expect((await h.store.list({ limit: 100 })).length).toBe(5);
    // another client has its own budget
    const other: RequestScope = { client: '198.51.100.21' };
    await runInScope(other, () => h.gate.beforeVerify(hookContext(accountable)));
    expect(other.receiptId).toBeDefined();
  });
});

describe('admission order and the pending table', () => {
  const accountable = loadRecordedCase('accountable');
  const other = loadRecordedCase('pin-mismatch-owner');

  it('does not charge a payer an allowance token for a payment the capacity cap turned away', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    const inner = new ScriptedReader(
      [...accountable.calls, ...other.calls],
      [recordedBlock(accountable), recordedBlock(other)],
    );
    const reader = new Proxy(inner, {
      get(target, name, receiver) {
        if (name === 'genesisHash') return async () => (await hold, target.genesisHash());
        return Reflect.get(target, name, receiver) as unknown;
      },
    });
    const tight = { capacity: 1, refillPerSecond: 0.0001, maxKeys: 10 };
    const h = await keep(
      harness(accountable, { reader, limits: { payer: tight, maxConcurrentResolves: 1 } }),
    );
    const slow = h.gate.beforeVerify(hookContext(accountable));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const turnedAway = await h.gate.beforeVerify(hookContext(other));
    expect(turnedAway).toMatchObject({ reason: 'aa_throttled:capacity' });
    release();
    expect(await slow).toBeUndefined();
    // the turned-away payer still has its one token
    const retry = await h.gate.beforeVerify(hookContext(other));
    expect(retry).toBeUndefined();
  });

  it('never evicts a waiting payment to make room: a full table makes new payments wait instead', async () => {
    const reader = new ScriptedReader(
      [...accountable.calls, ...other.calls],
      [recordedBlock(accountable), recordedBlock(other)],
    );
    const h = await keep(harness(accountable, { reader, maxPending: 1 }));
    expect(await h.gate.beforeVerify(hookContext(accountable))).toBeUndefined();
    const scope: RequestScope = {};
    const out = await runInScope(scope, () => h.gate.beforeVerify(hookContext(other)));
    expect(out).toMatchObject({ abort: true, reason: 'aa_throttled:capacity' });
    expect(scope.throttle?.detail).toBe('capacity');
    // the first payment is still waiting: its settle step does not say there is no record of it
    const settle = await h.gate.beforeSettle(hookContext(accountable));
    expect(settle && 'reason' in settle ? settle.reason : '').not.toBe('aa_unavailable:no_verify_record');
  });

  it('refuses a payment when a pin for another owner appeared while it was being checked', async () => {
    const calls: Array<string | undefined> = [];
    const racing = {
      get: (payer: string) => {
        calls.push(payer);
        // empty when the gate first looks, filled by someone else before it records its own pin
        return calls.length === 1
          ? undefined
          : {
              owner: '3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV',
              token: '0101010101010101',
              firstReceiptId: 'a'.repeat(64),
              firstSeenUnix: 1,
              updatedUnix: 1,
            };
      },
      put: () => Promise.resolve(),
    };
    const h = await keep(harness(accountable, { tofu: { book: racing } }));
    expect(await h.gate.beforeVerify(hookContext(accountable))).toMatchObject({
      abort: true,
      reason: 'aa_unavailable:pins',
    });
  });
});

describe('the pin book under concurrent saves', () => {
  const record = (n: number) => ({
    owner: '3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV',
    token: `${n.toString(16).padStart(2, '0')}00000000000000`,
    firstReceiptId: 'a'.repeat(64),
    firstSeenUnix: n,
    updatedUnix: n,
  });

  it('keeps every pin when many payers are first seen at once, and leaves no temporary file behind', async () => {
    const dir = dirOf();
    const path = join(dir, 'pins.json');
    const book = await FilePinBook.open(path);
    const payers = Array.from({ length: 25 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`);
    await Promise.all(payers.map((p, i) => book.put(p, record(i))));
    const reopened = await FilePinBook.open(path);
    for (const [i, p] of payers.entries()) expect(reopened.get(p)).toEqual(record(i));
    expect(readdirSync(dir)).toEqual(['pins.json']);
    expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')))).toHaveLength(25);
  });

  it('a failed save does not stop later saves, and does not change what is in memory', async () => {
    const book = await FilePinBook.open(join(dirOf(), 'pins.json'));
    await expect(book.put('not-an-address', record(1))).rejects.toThrow();
    await book.put(`0x${'1'.repeat(40)}`, record(2));
    expect(book.get(`0x${'1'.repeat(40)}`)).toEqual(record(2));
  });
});
