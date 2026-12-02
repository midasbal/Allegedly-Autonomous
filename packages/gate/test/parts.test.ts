import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Receipt } from '@allegedly-autonomous/core';
import { loadRecordedCase, loadRecordedCases } from '../../core/test/support/fixtures.js';
import { receiptFor } from '../../core/test/support/receipts.js';
import {
  ConcurrencyLimiter,
  FilePinBook,
  FileReceiptStore,
  KeyedTokenBuckets,
  StoreFullError,
  isPublishable,
} from '../src/index.js';
import { tempDir } from './support.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});
const temp = () => {
  const t = tempDir();
  cleanups.push(t.cleanup);
  return t.dir;
};
const openStore = async (dir: string, maxBytes?: number) => {
  const store = await FileReceiptStore.open({ dir, ...(maxBytes ? { maxBytes } : {}) });
  cleanups.push(() => store.close());
  return store;
};

const SETTLEMENT = { network: 'eip155:84532', transactionHash: `0x${'22'.repeat(32)}` } as const;

describe('FileReceiptStore', () => {
  it('stores receipts, finds them by id, and lists them newest first with a cursor', async () => {
    const store = await openStore(join(temp(), 'data'));
    const receipts: Receipt[] = [];
    for (const c of loadRecordedCases().slice(0, 5)) {
      const receipt = await receiptFor(c);
      receipts.push(receipt);
      await store.appendReceipt(receipt, 1000 + receipts.length);
    }
    expect((await store.get(receipts[2]!.id))?.receipt).toEqual(receipts[2]);
    expect(await store.get('f'.repeat(64))).toBeUndefined();
    const all = await store.list({ limit: 100 });
    expect(all.map((s) => s.receipt.id)).toEqual(receipts.map((r) => r.id).reverse());
    expect(all[0]?.recordedAtUnix).toBe(1005);
    const page = await store.list({ limit: 2, before: receipts[3]!.id });
    expect(page.map((s) => s.receipt.id)).toEqual([receipts[2]!.id, receipts[1]!.id]);
    expect(await store.list({ limit: 2, before: 'not-an-id' })).toEqual([]);
    expect(await store.list({ limit: 0 })).toEqual([]);
    expect((await store.list({ limit: 10_000 })).length).toBe(5);
  });

  it('stores the same receipt once', async () => {
    const store = await openStore(join(temp(), 'data'));
    const receipt = await receiptFor(loadRecordedCase('accountable'));
    await store.appendReceipt(receipt, 1);
    await store.appendReceipt(receipt, 2);
    expect(await store.list({ limit: 10 })).toHaveLength(1);
  });

  it('keeps data across a restart, including a settlement addendum', async () => {
    const dir = join(temp(), 'data');
    const first = await FileReceiptStore.open({ dir });
    const receipt = await receiptFor(loadRecordedCase('accountable'));
    await first.appendReceipt(receipt, 5);
    await first.appendSettlement(receipt.id, SETTLEMENT, 6);
    await first.close();
    const second = await openStore(dir);
    expect(second.skippedOnOpen).toBe(0);
    expect((await second.get(receipt.id))?.receipt).toEqual({ ...receipt, settlement: SETTLEMENT });
  });

  it('creates the directory and file with private modes', async () => {
    const dir = join(temp(), 'data');
    await openStore(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, 'receipts.jsonl')).mode & 0o777).toBe(0o600);
  });

  it('is append-only: later writes never change earlier bytes', async () => {
    const dir = join(temp(), 'data');
    const store = await openStore(dir);
    const [a, b] = await Promise.all([
      receiptFor(loadRecordedCase('accountable')),
      receiptFor(loadRecordedCase('key-revoked')),
    ]);
    await store.appendReceipt(a, 1);
    const afterFirst = readFileSync(join(dir, 'receipts.jsonl'));
    await store.appendReceipt(b, 2);
    await store.appendSettlement(a.id, SETTLEMENT, 3);
    const final = readFileSync(join(dir, 'receipts.jsonl'));
    expect(final.subarray(0, afterFirst.length).equals(afterFirst)).toBe(true);
    expect(final.length).toBeGreaterThan(afterFirst.length);
  });

  it('cuts off a half-written last line on open, and keeps appending cleanly', async () => {
    const dir = join(temp(), 'data');
    const first = await FileReceiptStore.open({ dir });
    const a = await receiptFor(loadRecordedCase('accountable'));
    await first.appendReceipt(a, 1);
    await first.close();
    appendFileSync(join(dir, 'receipts.jsonl'), '{"t":2,"kind":"receipt","receipt":{"v":"1"');
    const reopened = await openStore(dir);
    expect(reopened.skippedOnOpen).toBe(0);
    const b = await receiptFor(loadRecordedCase('key-revoked'));
    await reopened.appendReceipt(b, 3);
    await reopened.close();
    const again = await openStore(dir);
    expect(again.skippedOnOpen).toBe(0);
    expect((await again.list({ limit: 10 })).map((s) => s.receipt.id)).toEqual([b.id, a.id]);
  });

  it('skips and counts a line that does not parse or whose id does not match its body', async () => {
    const dir = join(temp(), 'data');
    const first = await FileReceiptStore.open({ dir });
    const good = await receiptFor(loadRecordedCase('accountable'));
    await first.appendReceipt(good, 1);
    await first.close();
    const forged = { ...(await receiptFor(loadRecordedCase('key-revoked'))), id: 'e'.repeat(64) };
    appendFileSync(join(dir, 'receipts.jsonl'), 'not json\n');
    appendFileSync(
      join(dir, 'receipts.jsonl'),
      `${JSON.stringify({ t: 2, kind: 'receipt', receipt: forged })}\n`,
    );
    appendFileSync(
      join(dir, 'receipts.jsonl'),
      `${JSON.stringify({ t: 3, kind: 'settlement', id: 'd'.repeat(64), settlement: SETTLEMENT })}\n`,
    );
    appendFileSync(join(dir, 'receipts.jsonl'), `${JSON.stringify({ t: 4, kind: 'surprise' })}\n`);
    const reopened = await openStore(dir);
    expect(reopened.skippedOnOpen).toBe(4);
    expect((await reopened.list({ limit: 10 })).map((s) => s.receipt.id)).toEqual([good.id]);
  });

  it('refuses a malformed receipt, a malformed settlement, and a settlement for an unknown receipt', async () => {
    const store = await openStore(join(temp(), 'data'));
    const good = await receiptFor(loadRecordedCase('accountable'));
    await expect(store.appendReceipt({ ...good, id: 'a'.repeat(64) }, 1)).rejects.toThrow('malformed');
    await expect(store.appendReceipt({ v: '1' } as unknown as Receipt, 1)).rejects.toThrow('malformed');
    await store.appendReceipt(good, 1);
    await expect(
      store.appendSettlement(good.id, { network: 'x', transactionHash: '0x12' } as never, 2),
    ).rejects.toThrow('malformed');
    await expect(store.appendSettlement('c'.repeat(64), SETTLEMENT, 2)).rejects.toThrow('no such receipt');
  });

  it('refuses to grow past its size cap, and says so', async () => {
    const dir = join(temp(), 'data');
    const good = await receiptFor(loadRecordedCase('accountable'));
    const store = await openStore(dir, JSON.stringify(good).length + 60);
    await store.appendReceipt(good, 1);
    await expect(
      store.appendReceipt(await receiptFor(loadRecordedCase('key-revoked')), 2),
    ).rejects.toBeInstanceOf(StoreFullError);
    expect((await store.list({ limit: 10 })).length).toBe(1);
  });

  it('serializes many appends made at once', async () => {
    const dir = join(temp(), 'data');
    const store = await openStore(dir);
    const receipts = await Promise.all(loadRecordedCases().map((c) => receiptFor(c)));
    await Promise.all(receipts.map((r, i) => store.appendReceipt(r, i)));
    expect((await store.list({ limit: 100 })).length).toBe(new Set(receipts.map((r) => r.id)).size);
    // every line in the file is complete JSON, and none was interleaved with another
    const lines = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(receipts.length);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });
});

describe('KeyedTokenBuckets', () => {
  const opts = { capacity: 3, refillPerSecond: 1, maxKeys: 2 };

  it('allows a burst up to capacity, then refuses with a retry time, then refills with the clock', () => {
    let now = 0;
    const buckets = new KeyedTokenBuckets(opts, () => now);
    expect([1, 2, 3].map(() => buckets.take('a').ok)).toEqual([true, true, true]);
    const refused = buckets.take('a');
    expect(refused).toEqual({ ok: false, retryAfterSeconds: 1 });
    now = 2500;
    expect(buckets.take('a').ok).toBe(true);
    expect(buckets.take('a').ok).toBe(true);
    expect(buckets.take('a').ok).toBe(false);
    now = 1_000_000;
    expect([1, 2, 3].map(() => buckets.take('a').ok)).toEqual([true, true, true]); // never above capacity
    expect(buckets.take('a').ok).toBe(false);
  });

  it('charges a cost, and keeps keys apart', () => {
    const buckets = new KeyedTokenBuckets(opts, () => 0);
    expect(buckets.take('a', 3).ok).toBe(true);
    expect(buckets.take('a', 1).ok).toBe(false);
    expect(buckets.take('b', 1).ok).toBe(true);
    const tooDear = buckets.take('c', 5);
    expect(tooDear).toEqual({ ok: false, retryAfterSeconds: 2 });
  });

  it('forgets the least recently used key past maxKeys', () => {
    const buckets = new KeyedTokenBuckets(opts, () => 0);
    buckets.take('a', 3);
    buckets.take('b');
    buckets.take('c');
    expect(buckets.size).toBe(2);
    expect(buckets.take('a', 3).ok).toBe(true); // a was evicted, so it starts full again
  });

  it.each([
    [{ capacity: 0, refillPerSecond: 1, maxKeys: 1 }],
    [{ capacity: 1, refillPerSecond: Number.NaN, maxKeys: 1 }],
    [{ capacity: 1, refillPerSecond: 1, maxKeys: -1 }],
  ])('rejects options %j', (bad) => {
    expect(() => new KeyedTokenBuckets(bad, () => 0)).toThrow();
  });
});

describe('ConcurrencyLimiter', () => {
  it('never queues, and a slot is free again once released (twice is harmless)', () => {
    const limiter = new ConcurrencyLimiter(2);
    const a = limiter.tryAcquire()!;
    const b = limiter.tryAcquire()!;
    expect(limiter.tryAcquire()).toBeNull();
    expect(limiter.inFlight).toBe(2);
    a();
    a();
    expect(limiter.inFlight).toBe(1);
    const c = limiter.tryAcquire();
    expect(c).not.toBeNull();
    expect(limiter.tryAcquire()).toBeNull();
    b();
    c!();
    expect(limiter.inFlight).toBe(0);
  });

  it.each([[0], [1.5], [-1], [Number.NaN]])('rejects a cap of %s', (n) => {
    expect(() => new ConcurrencyLimiter(n)).toThrow();
  });
});

describe('FilePinBook', () => {
  const record = {
    owner: '3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV',
    token: '5606000000000000',
    firstReceiptId: 'a'.repeat(64),
    firstSeenUnix: 10,
    updatedUnix: 10,
  };
  const payer = '0x999cC0E436d368FA77126eb5c956996FF060eDC0';

  it('saves a pin durably, keyed by lowercase address, with a private file mode', async () => {
    const path = join(temp(), 'pins.json');
    const book = await FilePinBook.open(path);
    expect(book.get(payer)).toBeUndefined();
    await book.put(payer, record);
    expect(book.get(payer.toLowerCase())).toEqual(record);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')))).toEqual([payer.toLowerCase()]);
    expect((await FilePinBook.open(path)).get(payer)).toEqual(record);
  });

  it.each([
    ['not json', 'nope'],
    ['an array', '[]'],
    ['a bad address key', JSON.stringify({ nope: record })],
    ['a bad record', JSON.stringify({ [payer.toLowerCase()]: { ...record, owner: 'x' } })],
    ['a record with a missing field', JSON.stringify({ [payer.toLowerCase()]: { owner: record.owner } })],
  ])('refuses to open a file that is %s, rather than starting with no pins', async (_label, content) => {
    const path = join(temp(), 'pins.json');
    writeFileSync(path, content);
    await expect(FilePinBook.open(path)).rejects.toThrow();
  });

  it('refuses a pin for something that is not an EVM address', async () => {
    const book = await FilePinBook.open(join(temp(), 'pins.json'));
    await expect(book.put('not-an-address', record)).rejects.toThrow('EVM address');
  });
});

describe('isPublishable', () => {
  const settled = async (): Promise<Receipt> => ({
    ...(await receiptFor(loadRecordedCase('accountable'))),
    settlement: SETTLEMENT,
  });

  it('holds back a receipt while its signed authorization could still be submitted on chain', async () => {
    const receipt = await receiptFor(loadRecordedCase('accountable'));
    const validBefore = Number(receipt.body.payment.authorization!.validBefore);
    expect(isPublishable(receipt, validBefore - 100)).toBe(false);
    expect(isPublishable(receipt, validBefore + 30)).toBe(false); // still inside the one-minute margin
    expect(isPublishable(receipt, validBefore + 61)).toBe(true);
  });

  it('releases a settled receipt at once, since its nonce is spent', async () => {
    expect(isPublishable(await settled(), 0)).toBe(true);
  });

  it('releases a receipt that holds no authorization, and holds back one with an unreadable expiry', async () => {
    const receipt = await receiptFor(loadRecordedCase('accountable'));
    const none: Receipt = {
      ...receipt,
      body: { ...receipt.body, payment: { ...receipt.body.payment, authorization: null } },
    };
    expect(isPublishable(none, 0)).toBe(true);
    const odd = structuredClone(receipt);
    odd.body.payment.authorization!.validBefore = '9'.repeat(40);
    expect(isPublishable(odd, 10 ** 12)).toBe(false);
  });
});
