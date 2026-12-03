import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentLogEntry } from '../src/agent-log.js';
import { auditAgentEntries, compareReceiptToAgentEntry, type AuditDeps } from '../src/audit.js';
import type { ReceiptV2 } from '../src/types-v2.js';
import {
  ORIGIN,
  agentEntryFor,
  makeEvidence,
  served,
  settlementOf,
  type Evidence,
} from './support/evidence.js';

// The audit: the agent's own log held against the seller's receipts. A settled payment the seller cannot produce a receipt for is
// an OMISSION; a receipt held back for its live authorization is PENDING, not missing.
let e: Evidence;
let settled: ReceiptV2;
let unsettled: ReceiptV2;
beforeAll(async () => {
  e = await makeEvidence();
  settled = e.receipts.find((r) => e.settled.has(r.id))!;
  unsettled = e.receipts.find(
    (r) => !e.settled.has(r.id) && r.body.payment.payloadKind === 'evm-exact-eip3009',
  )!;
});
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** A seller that holds exactly these receipts, as the store serves them. */
const sellerOf = (held: ReceiptV2[]): AuditDeps['fetchReceipt'] => {
  const byId = new Map(held.map((r) => [r.id, served(e, r)]));
  return (id) => {
    const r = byId.get(id);
    return Promise.resolve(r === undefined ? { status: 404 } : { status: 200, json: clone(r) });
  };
};
const deps = (held: ReceiptV2[], over: Partial<AuditDeps> = {}): AuditDeps => ({
  origin: ORIGIN,
  fetchReceipt: sellerOf(held),
  nowUnix: e.nowUnix,
  ...over,
});
const settledEntry = (over: Partial<Omit<AgentLogEntry, 'seq' | 'prev' | 'hash'>> = {}) =>
  agentEntryFor(settled, settlementOf(settled).transactionHash, null, over);

describe('a payment the seller can account for', () => {
  it('is ok when the receipt exists, is signed, and agrees with the agent entry', async () => {
    const report = await auditAgentEntries([settledEntry()], deps([settled]));
    expect(report.findings.map((f) => f.status)).toEqual(['ok']);
    expect(report.ok).toBe(true);
    expect(report.findings[0]!.detail).toContain('not replayed');
  });

  it('is ok after a replay when the replay passes, and says it replayed', async () => {
    const report = await auditAgentEntries(
      [settledEntry()],
      deps([settled], { replay: () => Promise.resolve({ ok: true, failed: [] }) }),
    );
    expect(report.findings[0]).toMatchObject({
      status: 'ok',
      detail: 'the receipt exists, replays and agrees',
    });
  });

  it('is PENDING, not missing, when the receipt exists and agrees and is held back for its live authorization', async () => {
    const entry = agentEntryFor(unsettled, null, null);
    const early =
      Number(
        (unsettled.body.payment as unknown as { authorization: { validBefore: string } }).authorization
          .validBefore,
      ) - 100;
    const report = await auditAgentEntries([entry], deps([unsettled], { nowUnix: early }));
    expect(report.findings.map((f) => f.status)).toEqual(['pending']);
    expect(report.ok).toBe(true);
    // later, once the authorization has expired, the same receipt is ok
    const later = await auditAgentEntries([entry], deps([unsettled]));
    expect(later.findings.map((f) => f.status)).toEqual(['ok']);
  });
});

describe('what the audit flags', () => {
  it('an OMISSION: a settled payment the seller has no receipt for', async () => {
    const report = await auditAgentEntries([settledEntry()], deps([]));
    expect(report.findings).toMatchObject([{ status: 'omission', receiptId: settled.id }]);
    expect(report.ok).toBe(false);
  });

  it('an omission when the seller named no receipt id at all for a settled payment', async () => {
    const report = await auditAgentEntries([settledEntry({ receiptIdHeader: null })], deps([settled]));
    expect(report.findings.map((f) => f.status)).toEqual(['omission']);
  });

  it('flags exactly the payment that is missing: of three, the one the seller does not hold', async () => {
    const others = e.receipts.filter((r) => e.settled.has(r.id) && r.id !== settled.id).slice(0, 2);
    let head: { seq: string; hash: string } | null = null;
    const entries: AgentLogEntry[] = [];
    for (const r of [others[0]!, settled, others[1]!]) {
      const entry = agentEntryFor(r, settlementOf(r).transactionHash, head);
      entries.push(entry);
      head = { seq: entry.seq, hash: entry.hash };
    }
    const report = await auditAgentEntries(entries, deps(others));
    expect(report.findings.map((f) => [f.seq, f.status])).toEqual([
      ['1', 'ok'],
      ['2', 'omission'],
      ['3', 'ok'],
    ]);
    expect(report.counts).toMatchObject({ ok: 2, omission: 1 });
  });

  it('a receipt id the seller gave and cannot produce, for a payment that did not settle, is missing_receipt and not an omission', async () => {
    const report = await auditAgentEntries(
      [agentEntryFor(unsettled, null, null, { outcome: 'seller_refused' })],
      deps([]),
    );
    expect(report.findings.map((f) => f.status)).toEqual(['missing_receipt']);
    expect(report.ok).toBe(false);
  });

  it.each([
    ['payer', { payer: '0x0000000000000000000000000000000000000001' }],
    ['payTo', { payTo: '0x0000000000000000000000000000000000000002' }],
    ['amount', { amount: '999999' }],
    ['asset', { asset: '0x0000000000000000000000000000000000000003' }],
    ['rail', { rail: 'ccd' as const }],
    ['settlement', { settlementTx: `0x${'9'.repeat(64)}` }],
  ])('a receipt that disagrees with the agent entry in the %s', async (field, over) => {
    const report = await auditAgentEntries([settledEntry(over)], deps([settled]));
    expect(report.findings[0]).toMatchObject({ status: 'disagrees' });
    expect(report.findings[0]!.detail).toContain(field);
    expect(report.ok).toBe(false);
  });

  it('a receipt whose settlement the seller does not record, for a payment the agent saw settle', async () => {
    const entry = agentEntryFor(unsettled, `0x${'8'.repeat(64)}`, null, { outcome: 'paid' });
    const report = await auditAgentEntries([entry], deps([unsettled]));
    expect(report.findings[0]).toMatchObject({ status: 'disagrees' });
    expect(report.findings[0]!.detail).toContain('settlement');
  });

  it('a receipt that does not replay', async () => {
    const report = await auditAgentEntries(
      [settledEntry()],
      deps([settled], { replay: () => Promise.resolve({ ok: false, failed: ['verdict.reevaluated'] }) }),
    );
    expect(report.findings[0]).toMatchObject({ status: 'not_replayable' });
    expect(report.findings[0]!.detail).toContain('verdict.reevaluated');
    expect(report.ok).toBe(false);
  });

  it('an invalid receipt: a body that is not what its id says, the wrong id, no recorder signature, not a receipt', async () => {
    const tampered = clone(served(e, settled)) as unknown as { body: { observedAtUnix: string } };
    tampered.body.observedAtUnix = '1';
    const unsigned = clone(served(e, settled)) as unknown as Record<string, unknown>;
    delete unsigned['recorderSignature'];
    const other = e.receipts.find((r) => r.id !== settled.id)!;
    for (const json of [tampered, unsigned, clone(served(e, other)), { not: 'a receipt' }]) {
      const report = await auditAgentEntries(
        [settledEntry()],
        deps([], { fetchReceipt: () => Promise.resolve({ status: 200, json }) }),
      );
      expect(report.findings[0]!.status).toBe('invalid_receipt');
    }
  });

  it('a seller that cannot be reached is unreachable: nothing is said about the entry, and the report is not ok', async () => {
    const down = await auditAgentEntries(
      [settledEntry()],
      deps([], { fetchReceipt: () => Promise.reject(new Error('refused')) }),
    );
    expect(down.findings[0]!.status).toBe('unreachable');
    const broken = await auditAgentEntries(
      [settledEntry()],
      deps([], { fetchReceipt: () => Promise.resolve({ status: 503 }) }),
    );
    expect(broken.findings[0]!.status).toBe('unreachable');
    expect(broken.ok).toBe(false);
  });
});

describe('what the audit does not judge', () => {
  it('an entry for another seller is left alone and counted, beside the entries that are for this one', async () => {
    const other = settledEntry({ sellerOrigin: 'http://elsewhere.test' });
    const report = await auditAgentEntries(
      [other, agentEntryFor(settled, settlementOf(settled).transactionHash, null)],
      deps([settled]),
    );
    expect(report).toMatchObject({ entries: 2, entriesForSeller: 1, ok: true });
    expect(report.findings.map((f) => f.status)).toEqual(['ok']);
  });

  it('an audit that matched no entry has audited nothing and does not pass', async () => {
    const entry = settledEntry({ sellerOrigin: 'http://elsewhere.test' });
    const report = await auditAgentEntries([entry], deps([]));
    expect(report).toMatchObject({ entries: 1, entriesForSeller: 0, findings: [], ok: false });
    expect((await auditAgentEntries([], deps([]))).ok).toBe(false);
  });

  it('a payment the agent did not make has nothing to audit', async () => {
    const entry = agentEntryFor(settled, null, null, { receiptIdHeader: null, outcome: 'payee_refused' });
    const report = await auditAgentEntries([entry], deps([]));
    expect(report.findings.map((f) => f.status)).toEqual(['no_payment']);
    expect(report.ok).toBe(true);
  });

  it('asks the seller for each receipt id once per entry, and for nothing else', async () => {
    const asked: string[] = [];
    await auditAgentEntries(
      [
        settledEntry(),
        agentEntryFor(settled, null, null, { receiptIdHeader: null, outcome: 'payee_refused' }),
      ],
      deps([settled], {
        fetchReceipt: (id) => (asked.push(id), sellerOf([settled])(id)),
      }),
    );
    expect(asked).toEqual([settled.id]);
  });
});

describe('the comparison of one receipt with one entry', () => {
  it('finds nothing when they agree, compares an EVM address without case, and a Concordium account exactly', () => {
    const r = served(e, settled);
    const entry = settledEntry();
    expect(compareReceiptToAgentEntry(r, entry)).toEqual([]);
    expect(compareReceiptToAgentEntry(r, { ...entry, payer: entry.payer!.toLowerCase() })).toEqual([]);
    expect(
      compareReceiptToAgentEntry(r, { ...entry, payTo: entry.payTo!.toUpperCase().replace('0X', '0x') }),
    ).toEqual([]);
  });

  it('lists every field that differs', () => {
    const entry = settledEntry({ payer: '0x01', amount: '1', asset: '0x02', payTo: '0x03', rail: 'ccd' });
    expect(compareReceiptToAgentEntry(served(e, settled), entry).sort()).toEqual([
      'amount',
      'asset',
      'payTo',
      'payer',
      'rail',
    ]);
  });
});
