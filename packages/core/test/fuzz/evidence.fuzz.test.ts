import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { AccountAddress } from '@concordium/web-sdk';
import { buildAgentLogEntry, verifyAgentLog, type AgentLogEntry } from '../../src/agent-log.js';
import { verifyBundleOffline, parseRelationship } from '../../src/bundle.js';
import { bytesToHex } from '../../src/bytes.js';
import { chainEntryHash } from '../../src/hash-chain.js';
import {
  ANCHOR_BYTES,
  buildReceiptLogEntry,
  decodeLogAnchor,
  encodeLogAnchor,
  verifyReceiptLog,
  type ReceiptLogEntry,
} from '../../src/receipt-log.js';
import { announce, fuzz } from '../support/fuzz.js';

announce('evidence.fuzz');

// Properties of the evidence formats. A log built entry by entry always verifies; any one change to it (a field, a deletion, a swap,
// an insertion) is caught, at the entry that changed or the one after it, and never later; an anchor reads back what was written;
// and the readers never throw, whatever they are given.
const hex64 = fc.stringMatching(/^[0-9a-f]{64}$/);
const step = fc.record({
  kind: fc.constantFrom<'receipt' | 'settlement'>('receipt', 'receipt', 'settlement'),
  pick: fc.nat(),
  at: fc.integer({ min: 0, max: 4_000_000_000 }),
  id: hex64,
});

/** A valid log from a list of steps: a settlement names a receipt already logged and not yet settled, else it is a new receipt. */
function logOf(
  steps: { kind: 'receipt' | 'settlement'; pick: number; at: number; id: string }[],
): ReceiptLogEntry[] {
  const entries: ReceiptLogEntry[] = [];
  const open: string[] = [];
  const used = new Set<string>();
  let head: { seq: string; hash: string } | null = null;
  for (const s of steps) {
    let kind = s.kind;
    let id = s.id;
    if (kind === 'settlement' && open.length > 0) {
      id = open.splice(s.pick % open.length, 1)[0]!;
    } else {
      kind = 'receipt';
      if (used.has(id)) continue;
      used.add(id);
      open.push(id);
    }
    const entry = buildReceiptLogEntry({ kind, receiptId: id, recordedAtUnix: String(s.at) }, head);
    entries.push(entry);
    head = { seq: entry.seq, hash: entry.hash };
  }
  return entries;
}
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('the receipt log chain, over every log', () => {
  it('a log built entry by entry verifies, and its head is its last entry', () => {
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 40 }), (steps) => {
        const entries = logOf(steps);
        fc.pre(entries.length > 0);
        const result = verifyReceiptLog(entries);
        expect(result.ok).toBe(true);
        if (result.ok)
          expect(result.head).toEqual({ seq: String(entries.length), hash: entries.at(-1)!.hash });
      }),
      fuzz(300),
    );
  });

  it('any one change is caught, at the entry that changed or the one after it, and never later', () => {
    fc.assert(
      fc.property(
        fc.array(step, { minLength: 3, maxLength: 30 }),
        fc.nat(),
        fc.nat(),
        fc.constantFrom('id', 'time', 'kind', 'hash', 'delete', 'swap', 'duplicate', 'insert', 'prev'),
        (steps, a, b, how) => {
          const entries = logOf(steps);
          fc.pre(entries.length >= 3);
          const copy = clone(entries);
          const i = a % copy.length;
          let first = i;
          switch (how) {
            case 'id':
              copy[i]!.receiptId = copy[i]!.receiptId === 'f'.repeat(64) ? 'e'.repeat(64) : 'f'.repeat(64);
              break;
            case 'time':
              copy[i]!.recordedAtUnix = String(Number(copy[i]!.recordedAtUnix) + 1);
              break;
            case 'kind':
              copy[i]!.kind = copy[i]!.kind === 'receipt' ? 'settlement' : 'receipt';
              break;
            case 'hash':
              copy[i]!.hash = copy[i]!.hash.startsWith('0') ? '1'.repeat(64) : '0'.repeat(64);
              break;
            case 'prev':
              copy[i]!.prev = copy[i]!.prev.startsWith('0') ? '1'.repeat(64) : '0'.repeat(64);
              break;
            case 'delete':
              copy.splice(i, 1);
              break;
            case 'swap': {
              const j = b % copy.length;
              fc.pre(j !== i);
              [copy[i], copy[j]] = [copy[j]!, copy[i]!];
              first = Math.min(i, j);
              break;
            }
            case 'duplicate':
              copy.splice(i, 0, clone(copy[i]!));
              break;
            case 'insert':
              copy.splice(
                i,
                0,
                buildReceiptLogEntry(
                  { kind: 'receipt', receiptId: 'a'.repeat(64), recordedAtUnix: '1' },
                  null,
                ),
              );
              break;
          }
          // the last entry deleted leaves a shorter log that verifies: nothing after it says it is gone (what an anchor is for)
          fc.pre(!(how === 'delete' && i === entries.length - 1));
          const result = verifyReceiptLog(copy);
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.break.index).toBeLessThanOrEqual(first + 1);
        },
      ),
      fuzz(500),
    );
  });

  it('an entry changed with its own hash recomputed breaks the chain at the next entry, never earlier', () => {
    fc.assert(
      fc.property(fc.array(step, { minLength: 3, maxLength: 20 }), fc.nat(), (steps, a) => {
        const entries = logOf(steps);
        fc.pre(entries.length >= 3);
        const i = a % (entries.length - 1);
        const copy = clone(entries);
        const changed = { ...copy[i]!, recordedAtUnix: String(Number(copy[i]!.recordedAtUnix) + 1) };
        copy[i] = { ...changed, hash: chainEntryHash(changed) };
        const result = verifyReceiptLog(copy);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.break).toMatchObject({ index: i + 1, reason: 'prev_mismatch' });
      }),
      fuzz(300),
    );
  });

  it('the verifier of a log never throws on any JSON value', () => {
    fc.assert(
      fc.property(fc.array(fc.jsonValue(), { maxLength: 6 }), (values) => {
        expect(() => verifyReceiptLog(values)).not.toThrow();
        expect(verifyReceiptLog(values).ok).toBe(values.length === 0);
      }),
      fuzz(400),
    );
  });
});

describe('the anchor, over every seq, head and seller', () => {
  const account = fc
    .uint8Array({ minLength: 32, maxLength: 32 })
    .map((b) => AccountAddress.fromBuffer(b.slice().buffer as ArrayBuffer).address);
  it('is 81 bytes and reads back exactly what was written', () => {
    fc.assert(
      fc.property(
        account,
        fc.bigInt({ min: 1n, max: 9_999_999_999_999_999_999n }),
        hex64,
        (seller, seq, head) => {
          const bytes = encodeLogAnchor({ seller, seq: seq.toString(), head });
          expect(bytes.length).toBe(ANCHOR_BYTES);
          expect(decodeLogAnchor(bytes)).toEqual({ seller, seq: seq.toString(), head });
        },
      ),
      fuzz(300),
    );
  });

  it('reads nothing but an anchor: any bytes either decode to something that encodes back to them, or to nothing', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 120 }), (bytes) => {
        const claim = decodeLogAnchor(bytes);
        if (claim !== null) expect(bytesToHex(encodeLogAnchor(claim))).toBe(bytesToHex(bytes));
      }),
      fuzz(1000),
    );
  });

  it('every single changed byte of an anchor is a different claim or no claim', () => {
    fc.assert(
      fc.property(
        account,
        hex64,
        fc.nat({ max: ANCHOR_BYTES - 1 }),
        fc.integer({ min: 1, max: 255 }),
        (seller, head, at, flip) => {
          const bytes = encodeLogAnchor({ seller, seq: '7', head });
          const changed = bytes.slice();
          changed[at] = changed[at]! ^ flip;
          const claim = decodeLogAnchor(changed);
          expect(claim === null || bytesToHex(encodeLogAnchor(claim)) !== bytesToHex(bytes)).toBe(true);
        },
      ),
      fuzz(500),
    );
  });
});

describe('the agent log chain, over every log', () => {
  const entryFields = fc.record({
    amount: fc.stringMatching(/^[1-9][0-9]{0,12}$/),
    outcome: fc.constantFrom('paid', 'seller_refused', 'payee_refused', 'failed'),
    receipt: fc.option(hex64, { nil: null }),
  });
  function agentLogOf(list: { amount: string; outcome: string; receipt: string | null }[]): AgentLogEntry[] {
    const out: AgentLogEntry[] = [];
    let head: { seq: string; hash: string } | null = null;
    for (const f of list) {
      const entry = buildAgentLogEntry(
        {
          sellerOrigin: 'http://127.0.0.1:4021',
          receiptIdHeader: f.receipt,
          settlementTx: null,
          rail: 'evm',
          payer: '0x0000000000000000000000000000000000000001',
          payTo: '0x0000000000000000000000000000000000000002',
          amount: f.amount,
          asset: '0x0000000000000000000000000000000000000003',
          block: null,
          payeeCheck: {
            policy: 'record',
            checked: true,
            accountable: false,
            reason: 'x',
            owner: null,
            token: null,
            namespace: null,
            block: null,
          },
          outcome: f.outcome as AgentLogEntry['outcome'],
        },
        head,
      );
      out.push(entry);
      head = { seq: entry.seq, hash: entry.hash };
    }
    return out;
  }

  it('verifies, and any one changed field or deleted or swapped entry is caught at or one after the change', () => {
    fc.assert(
      fc.property(
        fc.array(entryFields, { minLength: 3, maxLength: 15 }),
        fc.nat(),
        fc.constantFrom('amount', 'receipt', 'delete', 'swap'),
        (list, a, how) => {
          const entries = agentLogOf(list);
          expect(verifyAgentLog(entries).ok).toBe(true);
          const copy = clone(entries);
          const i = a % (copy.length - 1);
          if (how === 'amount') copy[i]!.amount = `${copy[i]!.amount}1`;
          else if (how === 'receipt')
            copy[i]!.receiptIdHeader = copy[i]!.receiptIdHeader === null ? 'a'.repeat(64) : null;
          else if (how === 'delete') copy.splice(i, 1);
          else {
            fc.pre(copy[i]!.hash !== copy[i + 1]!.hash);
            [copy[i], copy[i + 1]] = [copy[i + 1]!, copy[i]!];
          }
          const result = verifyAgentLog(copy);
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.break.index).toBeLessThanOrEqual(i + 1);
        },
      ),
      fuzz(300),
    );
  });
});

describe('the bundle readers, over every value', () => {
  it('verifying a bundle offline never throws, and a value that is not a bundle is refused at the shape', async () => {
    await fc.assert(
      fc.asyncProperty(fc.jsonValue(), async (value) => {
        const report = await verifyBundleOffline(value);
        expect(report.ok).toBe(false);
        expect(report.checks[0]!.name).toBe('bundle.shape');
      }),
      fuzz(300),
    );
  });

  it('a relationship is read or refused, and never throws', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (text) => {
        const r = parseRelationship(text);
        expect(r === null || typeof r.value === 'string').toBe(true);
      }),
      fuzz(500),
    );
  });
});
