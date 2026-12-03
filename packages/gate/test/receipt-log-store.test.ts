import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseJsonLines, verifyReceiptLog, type ReceiptLogEntry } from '@allegedly-autonomous/core';
import { loadRecordedCases } from '../../core/test/support/fixtures.js';
import { receiptFor } from '../../core/test/support/receipts.js';
import {
  ChainLogCorruptError,
  ChainLogFullError,
  FileChainLog,
  FileReceiptStore,
  LoggedReceiptStore,
  RECEIPT_LOG_FILENAME,
  StoreFullError,
} from '../src/index.js';
import { tempDir } from './support.js';

// The receipt store with its hash-chained log beside it: one entry for every receipt stored and every settlement attached, ids and
// hashes only, written after the store and repaired on open if a crash came between the two.
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});
const temp = () => {
  const t = tempDir();
  cleanups.push(t.cleanup);
  return t.dir;
};
const open = async (
  dir: string,
  options: Parameters<typeof LoggedReceiptStore.open>[0] extends infer O ? Partial<O> : never = {},
) => {
  const store = await LoggedReceiptStore.open({ dir, ...options });
  cleanups.push(() => store.close().catch(() => undefined));
  return store;
};
const receipts = async () => {
  const out = [];
  const seen = new Set<string>();
  for (const c of loadRecordedCases()) {
    const r = await receiptFor(c);
    if (!seen.has(r.id)) {
      seen.add(r.id);
      out.push(r);
    }
  }
  return out;
};
const settlement = (n: number) => ({
  network: 'eip155:84532',
  transactionHash: `0x${n.toString(16).padStart(64, '0')}`,
});
const logText = (dir: string) => readFileSync(join(dir, RECEIPT_LOG_FILENAME), 'utf8');
const logEntries = (dir: string) => {
  const parsed = parseJsonLines(logText(dir));
  if (!parsed.ok) throw new Error('log is not JSON');
  return parsed.values as ReceiptLogEntry[];
};

describe('the logged receipt store', () => {
  it('writes one entry for every receipt it stores and one for every settlement it attaches, in order, as a chain that verifies', async () => {
    const dir = temp();
    const store = await open(dir);
    const [a, b, c] = await receipts();
    await store.appendReceipt(a!, 100);
    await store.appendReceipt(b!, 101);
    await store.appendSettlement(a!.id, settlement(1), 102);
    await store.appendReceipt(c!, 103);
    const entries = logEntries(dir);
    expect(entries.map((e) => [e.seq, e.kind, e.receiptId.slice(0, 8), e.recordedAtUnix])).toEqual([
      ['1', 'receipt', a!.id.slice(0, 8), '100'],
      ['2', 'receipt', b!.id.slice(0, 8), '101'],
      ['3', 'settlement', a!.id.slice(0, 8), '102'],
      ['4', 'receipt', c!.id.slice(0, 8), '103'],
    ]);
    expect(verifyReceiptLog(entries)).toMatchObject({ ok: true, count: 4 });
    expect(store.log.head()).toEqual({ seq: '4', hash: entries[3]!.hash });
    // the store still serves the receipt with its settlement
    expect((await store.get(a!.id))!.receipt.settlement).toEqual(settlement(1));
  });

  it('holds ids and hashes only: nothing of a receipt body, so it can be published while an authorization is live', async () => {
    const dir = temp();
    const store = await open(dir);
    const [a] = await receipts();
    await store.appendReceipt(a!, 100);
    const text = logText(dir);
    expect(text).not.toContain('authorization');
    expect(text).not.toContain('signature');
    expect(text).not.toContain(JSON.stringify(a!.body).slice(0, 40));
    expect(Object.keys(logEntries(dir)[0]!).sort()).toEqual([
      'hash',
      'kind',
      'prev',
      'receiptId',
      'recordedAtUnix',
      'seq',
    ]);
  });

  it('logs a receipt once however many times it is stored, and a settlement once, and logs nothing for a settlement of no receipt', async () => {
    const dir = temp();
    const store = await open(dir);
    const [a] = await receipts();
    await store.appendReceipt(a!, 100);
    await store.appendReceipt(a!, 101);
    await store.appendSettlement(a!.id, settlement(1), 102);
    await store.appendSettlement(a!.id, settlement(2), 103);
    await expect(store.appendSettlement('f'.repeat(64), settlement(3), 104)).rejects.toThrow();
    expect(logEntries(dir).map((e) => e.kind)).toEqual(['receipt', 'settlement']);
  });

  it('logs nothing for a receipt the store turns away', async () => {
    const dir = temp();
    const store = await open(dir, { maxBytes: 1500 });
    const [a, b] = await receipts();
    await expect(store.appendReceipt(a!, 100)).rejects.toBeInstanceOf(StoreFullError);
    expect(logEntries(dir)).toEqual([]);
    expect(b).toBeDefined();
    await expect(store.appendReceipt({ ...a!, id: 'x' } as never, 1)).rejects.toThrow();
    expect(logEntries(dir)).toEqual([]);
  });

  it('keeps one valid chain when many appends are asked for at once', async () => {
    const dir = temp();
    const store = await open(dir);
    const all = await receipts();
    await Promise.all(all.map((r, i) => store.appendReceipt(r, 100 + i)));
    await Promise.all(all.map((r, i) => store.appendSettlement(r.id, settlement(i + 1), 200 + i)));
    const entries = logEntries(dir);
    expect(entries.length).toBe(all.length * 2);
    expect(verifyReceiptLog(entries).ok).toBe(true);
    expect(new Set(entries.filter((e) => e.kind === 'receipt').map((e) => e.receiptId)).size).toBe(
      all.length,
    );
  });

  it('survives a restart: it opens the log, verifies it, and goes on from its head', async () => {
    const dir = temp();
    const first = await LoggedReceiptStore.open({ dir });
    const [a, b] = await receipts();
    await first.appendReceipt(a!, 100);
    await first.close();
    const second = await open(dir);
    expect(second.recovered).toBe(0);
    expect(second.log.head()!.seq).toBe('1');
    await second.appendReceipt(b!, 101);
    expect(verifyReceiptLog(logEntries(dir))).toMatchObject({ ok: true, count: 2 });
  });

  it('calls the listener with each entry once it is durable, and not with the entries it repaired on open', async () => {
    const dir = temp();
    const seen: string[] = [];
    const store = await open(dir, { onLogged: (e: ReceiptLogEntry) => void seen.push(`${e.seq}:${e.kind}`) });
    const [a] = await receipts();
    await store.appendReceipt(a!, 100);
    await store.appendSettlement(a!.id, settlement(1), 101);
    expect(seen).toEqual(['1:receipt', '2:settlement']);
    // a listener that throws does not break the store
    const dir2 = temp();
    const bad = await open(dir2, {
      onLogged: () => {
        throw new Error('listener');
      },
    });
    await bad.appendReceipt(a!, 100);
    expect(logEntries(dir2)).toHaveLength(1);
  });
});

describe('a crash between the store and the log', () => {
  it('is repaired on open: a receipt and a settlement that are stored and not logged are appended, and counted', async () => {
    const dir = temp();
    const plain = await FileReceiptStore.open({ dir });
    const [a, b, c] = await receipts();
    await plain.appendReceipt(a!, 100);
    await plain.appendReceipt(b!, 101);
    await plain.appendSettlement(b!.id, settlement(1), 102);
    await plain.close();
    const store = await open(dir);
    expect(store.recovered).toBe(3);
    expect(logEntries(dir).map((e) => [e.kind, e.receiptId])).toEqual([
      ['receipt', a!.id],
      ['receipt', b!.id],
      ['settlement', b!.id],
    ]);
    await store.appendReceipt(c!, 103);
    expect(verifyReceiptLog(logEntries(dir)).ok).toBe(true);
  });

  it('a half-written last line of the log is cut off on open, and the chain goes on from the last whole entry', async () => {
    const dir = temp();
    const first = await LoggedReceiptStore.open({ dir });
    const [a, b] = await receipts();
    await first.appendReceipt(a!, 100);
    await first.close();
    appendFileSync(join(dir, RECEIPT_LOG_FILENAME), '{"seq":"2","kind":"rec');
    const store = await open(dir);
    expect(store.log.length).toBe(1);
    await store.appendReceipt(b!, 101);
    expect(verifyReceiptLog(logEntries(dir))).toMatchObject({ ok: true, count: 2 });
  });
});

describe('a log that does not verify is not appended to', () => {
  it('names the entry that breaks, and writes nothing', async () => {
    const dir = temp();
    const first = await LoggedReceiptStore.open({ dir });
    const [a, b] = await receipts();
    await first.appendReceipt(a!, 100);
    await first.appendReceipt(b!, 101);
    await first.close();
    const path = join(dir, RECEIPT_LOG_FILENAME);
    const original = readFileSync(path, 'utf8');
    writeFileSync(path, original.replace(a!.id, 'f'.repeat(64)));
    const failure = await LoggedReceiptStore.open({ dir }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ChainLogCorruptError);
    expect((failure as ChainLogCorruptError).brk).toMatchObject({ index: 0, reason: 'hash_mismatch' });
    expect(readFileSync(path, 'utf8')).toBe(original.replace(a!.id, 'f'.repeat(64)));
  });

  it('a line that is not JSON is named', async () => {
    const dir = temp();
    const first = await LoggedReceiptStore.open({ dir });
    const [a] = await receipts();
    await first.appendReceipt(a!, 100);
    await first.close();
    appendFileSync(join(dir, RECEIPT_LOG_FILENAME), 'not json\n');
    const failure = await LoggedReceiptStore.open({ dir }).catch((e: unknown) => e);
    expect((failure as ChainLogCorruptError).brk).toMatchObject({ index: 1, reason: 'not_json' });
  });
});

describe('when the log cannot be written', () => {
  it('the store stops taking receipts instead of keeping ones the log does not know of', async () => {
    const dir = temp();
    const store = await open(dir);
    const [a, b, c] = await receipts();
    await store.appendReceipt(a!, 100);
    await store.log.close();
    await expect(store.appendReceipt(b!, 101)).rejects.toThrow();
    await expect(store.appendReceipt(c!, 102)).rejects.toThrow(/failed earlier/);
  });
});

describe('the file chain log', () => {
  it('refuses to grow past its size', async () => {
    const dir = temp();
    const log = await FileChainLog.open<{ seq: string; hash: string }>(join(dir, 'x.jsonl'), () => true, {
      maxBytes: 300,
    });
    cleanups.push(() => log.close());
    await log.append({ a: 'one' });
    await expect(log.append({ a: 'two' })).rejects.toBeInstanceOf(ChainLogFullError);
    await expect(log.append({ a: 'three' })).rejects.toBeInstanceOf(ChainLogFullError);
    expect(log.length).toBe(1);
  });
});
