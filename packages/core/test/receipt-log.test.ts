import { beforeAll, describe, expect, it } from 'vitest';
import { bytesToHex } from '../src/bytes.js';
import { CHAIN_GENESIS, chainEntryHash } from '../src/hash-chain.js';
import {
  ANCHOR_BYTES,
  REGISTER_DATA_MAX_BYTES,
  anchorBytesOfEventHex,
  buildReceiptLogEntry,
  decodeLogAnchor,
  encodeLogAnchor,
  parseAnchorRecord,
  parseJsonLines,
  verifyAnchorsOffline,
  verifyAnchorsOnline,
  verifyReceiptLog,
  type ReceiptLogEntry,
} from '../src/receipt-log.js';
import { SELLER, anchorAt, makeEvidence, nodeServing, type Evidence } from './support/evidence.js';

// The seller's receipt log: a hash chain over ids and hashes, and its anchors. The first entry that breaks is named.
let e: Evidence;
let entries: ReceiptLogEntry[];
beforeAll(async () => {
  e = await makeEvidence();
  entries = e.entries;
});
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** The entry with one field changed and its own hash recomputed, so only the CHAIN (not the entry's own hash) is what breaks. */
const rehashed = (entry: ReceiptLogEntry, change: Partial<ReceiptLogEntry>): ReceiptLogEntry => {
  const next = { ...entry, ...change };
  return { ...next, hash: chainEntryHash(next) };
};

describe('the receipt log chain', () => {
  it('verifies a log built entry by entry: contiguous seqs from 1, the first prev 64 zeros, every hash the canonical hash', () => {
    expect(entries.length).toBeGreaterThan(8);
    expect(entries[0]!.seq).toBe('1');
    expect(entries[0]!.prev).toBe(CHAIN_GENESIS);
    const result = verifyReceiptLog(entries);
    expect(result).toMatchObject({ ok: true, count: entries.length, head: { seq: String(entries.length) } });
  });

  it('the log of nothing verifies and has no head', () => {
    expect(verifyReceiptLog([])).toEqual({ ok: true, count: 0, head: null });
  });

  it('holds ids and hashes only: no entry has a field that could carry a receipt body', () => {
    for (const entry of entries)
      expect(Object.keys(entry).sort()).toEqual([
        'hash',
        'kind',
        'prev',
        'receiptId',
        'recordedAtUnix',
        'seq',
      ]);
    expect(JSON.stringify(entries)).not.toContain('authorization');
  });

  it('every number is a decimal string', () => {
    for (const entry of entries) for (const v of Object.values(entry)) expect(typeof v).toBe('string');
  });

  it.each([
    [
      'a changed receipt id',
      (l: ReceiptLogEntry[]) => void (l[3]!.receiptId = 'f'.repeat(64)),
      3,
      'hash_mismatch',
    ],
    ['a changed time', (l: ReceiptLogEntry[]) => void (l[3]!.recordedAtUnix = '1'), 3, 'hash_mismatch'],
    [
      'a changed kind',
      (l: ReceiptLogEntry[]) => void (l[4]!.kind = l[4]!.kind === 'receipt' ? 'settlement' : 'receipt'),
      4,
      'hash_mismatch',
    ],
    ['a changed hash', (l: ReceiptLogEntry[]) => void (l[5]!.hash = 'e'.repeat(64)), 5, 'hash_mismatch'],
    ['a deleted entry', (l: ReceiptLogEntry[]) => void l.splice(4, 1), 4, 'seq_not_contiguous'],
    [
      'two swapped entries',
      (l: ReceiptLogEntry[]) => void ([l[2], l[3]] = [l[3]!, l[2]!]),
      2,
      'seq_not_contiguous',
    ],
    ['the first entry removed', (l: ReceiptLogEntry[]) => void l.shift(), 0, 'seq_not_contiguous'],
    ['a wrong first prev', (l: ReceiptLogEntry[]) => void (l[0]!.prev = '1'.repeat(64)), 0, 'prev_mismatch'],
    [
      'a field added',
      (l: ReceiptLogEntry[]) => void Object.assign(l[2]!, { extra: 'x' }),
      2,
      'entry_malformed',
    ],
    [
      'a field removed',
      (l: ReceiptLogEntry[]) => void delete (l[2] as Partial<ReceiptLogEntry>).recordedAtUnix,
      2,
      'entry_malformed',
    ],
    [
      'a receipt id that is not 64 hex characters',
      (l: ReceiptLogEntry[]) => void (l[1]!.receiptId = 'abc'),
      1,
      'entry_malformed',
    ],
    [
      'a seq that is a number',
      (l: ReceiptLogEntry[]) => void ((l[1] as unknown as Record<string, unknown>)['seq'] = 2),
      1,
      'entry_malformed',
    ],
    [
      'a kind that is not a kind',
      (l: ReceiptLogEntry[]) => void ((l[1] as unknown as Record<string, unknown>)['kind'] = 'refusal'),
      1,
      'entry_malformed',
    ],
  ])('names the first entry that breaks: %s', (_name, change, index, reason) => {
    const copy = clone(entries);
    change(copy);
    const result = verifyReceiptLog(copy);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.break).toMatchObject({ index, reason });
  });

  it('an entry whose own hash was recomputed after a change still breaks the chain at the NEXT entry', () => {
    const copy = clone(entries);
    copy[3] = rehashed(copy[3]!, { recordedAtUnix: '1' });
    const result = verifyReceiptLog(copy);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.break).toMatchObject({ index: 4, reason: 'prev_mismatch' });
  });

  it('a whole log rebuilt after a deletion verifies on its own: what an anchor is for', () => {
    // a seller that deletes entry 4 and chains the rest again: nothing in the log shows it, an anchor made before does
    const omitted = entries[3]!.receiptId;
    const kept = entries.filter((entry) => entry.receiptId !== omitted);
    expect(kept.length).toBeLessThan(entries.length);
    let head: { seq: string; hash: string } | null = null;
    const rebuilt = kept.map((entry) => {
      const next = buildReceiptLogEntry(
        { kind: entry.kind, receiptId: entry.receiptId, recordedAtUnix: entry.recordedAtUnix },
        head,
      );
      head = { seq: next.seq, hash: next.hash };
      return next;
    });
    expect(verifyReceiptLog(rebuilt).ok).toBe(true);
    const anchor = anchorAt(entries, 8);
    expect(verifyAnchorsOffline(rebuilt, [anchor])).toMatchObject({
      index: 0,
      reason: 'anchor_head_not_in_log',
    });
  });

  it('refuses a settlement that names no receipt before it, a receipt logged twice and a settlement twice', () => {
    const base = entries[0]!;
    const settlementFirst = [
      buildReceiptLogEntry({ kind: 'settlement', receiptId: base.receiptId, recordedAtUnix: '1' }, null),
    ];
    expect(verifyReceiptLog(settlementFirst)).toMatchObject({
      ok: false,
      break: { reason: 'settlement_without_receipt' },
    });
    const a = buildReceiptLogEntry({ kind: 'receipt', receiptId: base.receiptId, recordedAtUnix: '1' }, null);
    const b = buildReceiptLogEntry({ kind: 'receipt', receiptId: base.receiptId, recordedAtUnix: '2' }, a);
    expect(verifyReceiptLog([a, b])).toMatchObject({
      ok: false,
      break: { index: 1, reason: 'receipt_id_repeated' },
    });
    const s1 = buildReceiptLogEntry(
      { kind: 'settlement', receiptId: base.receiptId, recordedAtUnix: '2' },
      a,
    );
    const s2 = buildReceiptLogEntry(
      { kind: 'settlement', receiptId: base.receiptId, recordedAtUnix: '3' },
      s1,
    );
    expect(verifyReceiptLog([a, s1, s2])).toMatchObject({
      ok: false,
      break: { index: 2, reason: 'settlement_repeated' },
    });
  });

  it('a segment is checked from where it says it starts, and a wrong start is named', () => {
    const segment = entries.slice(4, 9);
    const options = { segment: true, firstPrev: entries[3]!.hash, firstSeq: entries[4]!.seq };
    expect(verifyReceiptLog(segment, options).ok).toBe(true);
    expect(verifyReceiptLog(segment, { ...options, firstPrev: CHAIN_GENESIS })).toMatchObject({
      ok: false,
      break: { reason: 'prev_mismatch' },
    });
    expect(verifyReceiptLog(segment, { ...options, firstSeq: '2' })).toMatchObject({
      ok: false,
      break: { reason: 'seq_not_contiguous' },
    });
  });

  it('reads JSON Lines and names the first line that is not JSON', () => {
    expect(parseJsonLines('{"a":"1"}\n{"b":"2"}\n')).toEqual({ ok: true, values: [{ a: '1' }, { b: '2' }] });
    expect(parseJsonLines('{"a":"1"}\nnot json\n{"b":"2"}\n')).toEqual({ ok: false, line: 1 });
  });
});

describe('the anchor: what a register-data transaction carries', () => {
  const head = 'ab'.repeat(32);
  it('is 81 bytes: the tag aa-log/v1, the seller account (32 bytes), the seq (8 bytes, big endian) and the head (32 bytes)', () => {
    const bytes = encodeLogAnchor({ seller: SELLER, seq: '258', head });
    expect(bytes.length).toBe(ANCHOR_BYTES);
    expect(ANCHOR_BYTES).toBe(81);
    expect(ANCHOR_BYTES).toBeLessThan(REGISTER_DATA_MAX_BYTES);
    expect(new TextDecoder().decode(bytes.subarray(0, 9))).toBe('aa-log/v1');
    expect(bytesToHex(bytes.subarray(41, 49))).toBe('0000000000000102');
    expect(bytesToHex(bytes.subarray(49))).toBe(head);
  });

  it('reads back exactly what was written, for every seq a log can have', () => {
    for (const seq of ['1', '2', '255', '256', '65536', '9007199254740993', '9999999999999999999']) {
      expect(decodeLogAnchor(encodeLogAnchor({ seller: SELLER, seq, head }))).toEqual({
        seller: SELLER,
        seq,
        head,
      });
    }
  });

  it('refuses to write a seq of 0 or past 2^64, a head that is not a hash, and an address that is not an account', () => {
    expect(() => encodeLogAnchor({ seller: SELLER, seq: '0', head })).toThrow();
    expect(() => encodeLogAnchor({ seller: SELLER, seq: '18446744073709551616', head })).toThrow();
    expect(() => encodeLogAnchor({ seller: SELLER, seq: '1', head: 'AB'.repeat(32) })).toThrow();
    expect(() => encodeLogAnchor({ seller: 'not an account', seq: '1', head })).toThrow();
  });

  it('reads nothing but exactly an anchor', () => {
    const good = encodeLogAnchor({ seller: SELLER, seq: '5', head });
    expect(decodeLogAnchor(good.subarray(0, 80))).toBeNull();
    expect(decodeLogAnchor(new Uint8Array([...good, 0]))).toBeNull();
    const otherTag = good.slice();
    otherTag[8] = 0x32;
    expect(decodeLogAnchor(otherTag)).toBeNull();
    const zeroSeq = good.slice();
    zeroSeq.fill(0, 41, 49);
    expect(decodeLogAnchor(zeroSeq)).toBeNull();
    expect(decodeLogAnchor(new Uint8Array(0))).toBeNull();
  });

  it('takes the data of the node event with or without a length prefix, and refuses anything else', () => {
    const hex = bytesToHex(encodeLogAnchor({ seller: SELLER, seq: '5', head }));
    expect(anchorBytesOfEventHex(hex)?.length).toBe(81);
    expect(anchorBytesOfEventHex(`0051${hex}`)?.length).toBe(81);
    expect(anchorBytesOfEventHex(`0052${hex}`)).toBeNull();
    expect(anchorBytesOfEventHex('zz')).toBeNull();
    expect(anchorBytesOfEventHex(hex.slice(2))).toBeNull();
  });
});

describe('the anchors file and the anchors against the log', () => {
  it('each anchor record has exactly its six fields, in their exact forms', () => {
    const a = anchorAt(entries, 4);
    expect(parseAnchorRecord(a)).toEqual(a);
    for (const bad of [
      { ...a, seq: '0' },
      { ...a, seq: 4 },
      { ...a, head: 'XYZ' },
      { ...a, seller: 'nope' },
      { ...a, extra: '1' },
      { ...a, txHash: a.txHash.toUpperCase() },
      { ...a, atUnix: '-1' },
    ])
      expect(parseAnchorRecord(bad)).toBeNull();
  });

  it('offline: an anchor whose head is the hash of the log entry at its seq passes, and the first that is not is named', () => {
    const anchors = [anchorAt(entries, 4, 1), anchorAt(entries, 9, 2)];
    expect(verifyAnchorsOffline(entries, anchors)).toBeNull();
    const wrong = [anchors[0]!, { ...anchors[1]!, head: 'd'.repeat(64) }];
    expect(verifyAnchorsOffline(entries, wrong)).toMatchObject({
      index: 1,
      reason: 'anchor_head_not_in_log',
    });
    expect(verifyAnchorsOffline(entries, [{ ...anchors[0]!, seq: '999' }])).toMatchObject({
      reason: 'anchor_seq_not_in_log',
    });
    expect(verifyAnchorsOffline(entries, [anchors[0], { nope: 1 }])).toMatchObject({
      index: 1,
      reason: 'anchor_malformed',
    });
  });

  it('online: every anchor transaction must be finalized, sent by the seller, and carry exactly the claimed seq and head', async () => {
    const anchors = [anchorAt(entries, 4, 1), anchorAt(entries, 9, 2)];
    expect(await verifyAnchorsOnline(entries, anchors, nodeServing(anchors))).toBeNull();
  });

  it.each([
    ['a transaction the node does not have', {}, 'anchor_tx_not_found'],
    ['a transaction that is not finalized', { finalized: false }, 'anchor_tx_not_finalized'],
    ['a transaction that failed', { success: false }, 'anchor_tx_failed'],
    ['a transaction that is not register data', { type: 'transfer' }, 'anchor_tx_not_register_data'],
    [
      'a transaction sent by another account',
      { sender: '3XsqC5iqrX8fNJ4arWQBrxuQNmVQyUGoTRbisgiyKrobUB32A2' },
      'anchor_sender_mismatch',
    ],
    ['a transaction with no data', { data: null }, 'anchor_data_missing'],
    ['a transaction whose data is not an anchor', { data: 'abcd' }, 'anchor_data_malformed'],
    ['a transaction in another block', { blockHash: 'f'.repeat(64) }, 'anchor_block_mismatch'],
  ])('online: %s is named', async (_name, over, reason) => {
    const anchors = [anchorAt(entries, 4, 1), anchorAt(entries, 9, 2)];
    const node = nodeServing(anchors, over as never);
    const served = reason === 'anchor_tx_not_found' ? nodeServing([anchors[1]!]) : node;
    const result = await verifyAnchorsOnline(entries, anchors, served);
    expect(result).toMatchObject({ index: 0, reason });
  });

  it('online: data that is an anchor for ANOTHER head, seq or seller is not this anchor', async () => {
    const anchors = [anchorAt(entries, 4, 1)];
    for (const claim of [
      { seller: SELLER, seq: '4', head: 'c'.repeat(64) },
      { seller: SELLER, seq: '5', head: anchors[0]!.head },
      { seller: '3XsqC5iqrX8fNJ4arWQBrxuQNmVQyUGoTRbisgiyKrobUB32A2', seq: '4', head: anchors[0]!.head },
    ]) {
      const node = nodeServing(anchors, { data: bytesToHex(encodeLogAnchor(claim)) });
      expect(await verifyAnchorsOnline(entries, anchors, node)).toMatchObject({
        index: 0,
        reason: 'anchor_data_mismatch',
      });
    }
  });

  it('online: an anchor that does not match the log is refused before the node is asked', async () => {
    let asked = 0;
    const reader = { transactionByHash: () => (asked++, Promise.resolve(null)) };
    const result = await verifyAnchorsOnline(
      entries,
      [{ ...anchorAt(entries, 4), head: '9'.repeat(64) }],
      reader,
    );
    expect(result).toMatchObject({ reason: 'anchor_head_not_in_log' });
    expect(asked).toBe(0);
  });
});
