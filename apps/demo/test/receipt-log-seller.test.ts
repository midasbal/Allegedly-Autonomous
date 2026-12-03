import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifyReceiptLog, type ReceiptLogEntry } from '@allegedly-autonomous/core';
import { openReceiptLog } from '@allegedly-autonomous/gate';
import { loadRecordedCase } from '../../../packages/core/test/support/fixtures.js';
import { anchorAt, makeEvidence } from '../../../packages/core/test/support/evidence.js';
import { startSeller, type TestSeller } from './support.js';

// The seller publishes its receipt log: ids and hashes only, so it is safe to publish while an authorization is live.
const base = loadRecordedCase('accountable');
const sellers: TestSeller[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (sellers.length > 0) await sellers.pop()!.cleanup();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function sellerWithLog(entryCount: number) {
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-seller-log-'));
  dirs.push(dir);
  const log = await openReceiptLog(join(dir, 'receipt-log.jsonl'));
  const evidence = await makeEvidence();
  for (let i = 0; i < entryCount; i++) {
    const e = evidence.entries[i]!;
    await log.append({ kind: e.kind, receiptId: e.receiptId, recordedAtUnix: e.recordedAtUnix });
  }
  const anchorsFile = join(dir, 'log-anchors.jsonl');
  const anchor = anchorAt(log.entries() as ReceiptLogEntry[], Math.min(3, entryCount), 1);
  writeFileSync(anchorsFile, `${JSON.stringify(anchor)}\n`);
  const seller = await startSeller(base, { seller: { receiptLog: { log, anchorsFile } } });
  sellers.push(seller);
  return { seller, log, anchor };
}

describe('GET /receipt-log', () => {
  it('serves the entries and the head, which verify as a chain, and nothing of a receipt body', async () => {
    const { seller, log } = await sellerWithLog(6);
    const response = await seller.app.request('/receipt-log');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      head: { seq: string; hash: string };
      from: string;
      entries: ReceiptLogEntry[];
    };
    expect(body.head).toEqual(log.head());
    expect(body.from).toBe('1');
    expect(body.entries).toHaveLength(6);
    expect(verifyReceiptLog(body.entries).ok).toBe(true);
    expect(JSON.stringify(body)).not.toContain('authorization');
    for (const entry of body.entries)
      expect(Object.keys(entry).sort()).toEqual([
        'hash',
        'kind',
        'prev',
        'receiptId',
        'recordedAtUnix',
        'seq',
      ]);
  });

  it('pages: from a seq, with a limit, and the page chains onto the one before it', async () => {
    const { seller } = await sellerWithLog(6);
    const first = (await (await seller.app.request('/receipt-log?limit=2')).json()) as {
      entries: ReceiptLogEntry[];
    };
    const second = (await (await seller.app.request('/receipt-log?from=3&limit=2')).json()) as {
      from: string;
      entries: ReceiptLogEntry[];
    };
    expect(first.entries.map((e) => e.seq)).toEqual(['1', '2']);
    expect(second.from).toBe('3');
    expect(second.entries.map((e) => e.seq)).toEqual(['3', '4']);
    expect(second.entries[0]!.prev).toBe(first.entries[1]!.hash);
    expect(
      verifyReceiptLog(second.entries, { segment: true, firstPrev: first.entries[1]!.hash, firstSeq: '3' })
        .ok,
    ).toBe(true);
  });

  it('refuses a from that is not a seq', async () => {
    const { seller } = await sellerWithLog(2);
    for (const from of ['0', '-1', 'x', '1.5', '99999999999999999999'])
      expect((await seller.app.request(`/receipt-log?from=${from}`)).status).toBe(400);
  });

  it('is not served by a seller that keeps no log', async () => {
    const seller = await startSeller(base);
    sellers.push(seller);
    expect((await seller.app.request('/receipt-log')).status).toBe(404);
    expect((await seller.app.request('/receipt-log/anchors')).status).toBe(404);
  });
});

describe('GET /receipt-log/anchors', () => {
  it('serves the anchors file', async () => {
    const { seller, anchor } = await sellerWithLog(5);
    const body = (await (await seller.app.request('/receipt-log/anchors')).json()) as { anchors: unknown[] };
    expect(body.anchors).toEqual([anchor]);
  });
});
