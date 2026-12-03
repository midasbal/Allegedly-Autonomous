// Test support for the evidence formats (receipt log, anchors, agent log, audit, bundle): real signed v2 receipts made from the
// recorded live cases, a log built over them, anchors, a node that serves the anchor transactions, and agent log entries that
// agree with the receipts. Nothing here is a mock of the code under test.
import { encodeLogAnchor } from '../../src/receipt-log.js';
import { bytesToHex } from '../../src/bytes.js';
import { buildAgentLogEntry, type AgentLogEntry } from '../../src/agent-log.js';
import type { TransactionRecord } from '../../src/chain/reader.js';
import { withSettlement, recorderFromAccount } from '../../src/receipt.js';
import { buildReceiptLogEntry, type AnchorRecord, type ReceiptLogEntry } from '../../src/receipt-log.js';
import type { Policy } from '../../src/types.js';
import type { ReceiptV2 } from '../../src/types-v2.js';
import { loadNamespaceCase, namespaceCaseNames, type NamespaceCase } from './fixtures.js';
import { receiptV2For, recorderAccount } from './receipts-v2.js';
import type { RecordedCall } from './recorded-reader.js';

export { recorderAccount };
export const recorder = recorderFromAccount(recorderAccount);

export const SELLER = '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C';
export const ORIGIN = 'http://127.0.0.1:4021';

/** The settlement a settled EVM receipt carries: a transaction hash that is a function of the receipt id, so each is its own. */
export const settlementOf = (receipt: ReceiptV2) => ({
  network: 'eip155:84532',
  transactionHash: `0x${receipt.id.slice(0, 64)}`,
});

export const payerOf = (receipt: ReceiptV2): string => receipt.body.payer?.address ?? '';

/** The recorded node responses behind the receipts of makeEvidence, so a replay of them passes from recorded bytes. */
export const allCalls: RecordedCall[] = [];

export interface Evidence {
  /** The receipts, in the order the seller stored them. Those in `settled` carry a settlement addendum. */
  receipts: ReceiptV2[];
  settled: Set<string>;
  /** The seller's receipt log over them: a receipt entry for each, then a settlement entry for each settled one, in order. */
  entries: ReceiptLogEntry[];
  /** The payer with the most receipts: the relationship to bundle. */
  payer: string;
  nowUnix: number;
}

/** A stored receipt as the store serves it: with its settlement addendum when it has one. */
export const served = (e: Evidence, receipt: ReceiptV2): ReceiptV2 =>
  e.settled.has(receipt.id) ? withSettlement(receipt, settlementOf(receipt)) : receipt;

/**
 * Real v2 receipts made from the recorded cases, signed by the test recorder. Every other receipt is settled. `nowUnix` is long after
 * every authorization in them expired, so every one is publishable unless a test moves the clock back.
 */
export async function makeEvidence(): Promise<Evidence> {
  const cases: NamespaceCase[] = namespaceCaseNames().map(loadNamespaceCase);
  const receipts: ReceiptV2[] = [];
  const seen = new Set<string>();
  allCalls.length = 0;
  for (const c of cases) allCalls.push(...c.calls);
  // each case three times, observed a few seconds apart: the same recorded reads, and a distinct signed receipt each time
  for (const shift of [0, 7, 13]) {
    for (const c of cases) {
      const receipt = await receiptV2For(
        { ...c, nowUnix: c.nowUnix + shift },
        { policy: c.policy as Policy },
      );
      if (seen.has(receipt.id)) continue;
      seen.add(receipt.id);
      receipts.push(receipt);
    }
  }
  const settled = new Set(receipts.filter((_, i) => i % 2 === 0).map((r) => r.id));
  const entries: ReceiptLogEntry[] = [];
  let head: { seq: string; hash: string } | null = null;
  const push = (kind: 'receipt' | 'settlement', id: string, at: number): void => {
    const entry = buildReceiptLogEntry({ kind, receiptId: id, recordedAtUnix: String(at) }, head);
    entries.push(entry);
    head = { seq: entry.seq, hash: entry.hash };
  };
  receipts.forEach((r, i) => {
    push('receipt', r.id, 1_700_000_000 + i);
    if (settled.has(r.id)) push('settlement', r.id, 1_700_000_000 + i);
  });
  const counts = new Map<string, number>();
  for (const r of receipts) counts.set(payerOf(r), (counts.get(payerOf(r)) ?? 0) + 1);
  const payer = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  return { receipts, settled, entries, payer, nowUnix: 2_000_000_000 };
}

/** An anchor record over the entry at `seq`, as the seller would have written it after a finalized transaction. */
export function anchorAt(entries: readonly ReceiptLogEntry[], seq: number, tag = 0): AnchorRecord {
  const entry = entries[seq - 1]!;
  return {
    txHash: `${tag.toString(16).padStart(2, '0')}${'ab'.repeat(31)}`,
    block: `${tag.toString(16).padStart(2, '0')}${'cd'.repeat(31)}`,
    seq: entry.seq,
    head: entry.hash,
    seller: SELLER,
    atUnix: String(1_700_001_000 + seq),
  };
}

/** A node that serves the register-data transaction of each anchor, exactly as the seller sent it. */
export function nodeServing(anchors: readonly AnchorRecord[], over: Partial<TransactionRecord> = {}) {
  const records = new Map<string, TransactionRecord>(
    anchors.map((a) => [
      a.txHash,
      {
        hash: a.txHash,
        blockHash: a.block,
        finalized: true,
        success: true,
        sender: a.seller,
        sponsor: null,
        type: 'registerData',
        recipient: null,
        amount: null,
        asset: null,
        cost: '1000000',
        data: bytesToHex(encodeLogAnchor({ seller: a.seller, seq: a.seq, head: a.head })),
        ...over,
      },
    ]),
  );
  return {
    transactionByHash: (hash: string): Promise<TransactionRecord | null> =>
      Promise.resolve(records.get(hash) ?? null),
  };
}

/** An agent log entry that agrees with a receipt the seller holds. */
export function agentEntryFor(
  receipt: ReceiptV2,
  settledTx: string | null,
  head: { seq: string; hash: string } | null,
  over: Partial<Omit<AgentLogEntry, 'seq' | 'prev' | 'hash'>> = {},
): AgentLogEntry {
  const requirements = (receipt.body.payment as unknown as { requirements: Record<string, string> })
    .requirements;
  return buildAgentLogEntry(
    {
      sellerOrigin: ORIGIN,
      receiptIdHeader: receipt.id,
      settlementTx: settledTx,
      rail: 'evm',
      payer: payerOf(receipt),
      payTo: requirements['payTo']!,
      amount: requirements['amount']!,
      asset: requirements['asset']!,
      block: null,
      payeeCheck: {
        policy: 'record',
        checked: true,
        accountable: true,
        reason: 'accountable',
        owner: '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C',
        token: '9a06000000000000',
        namespace: 'eip155:84532',
        block: null,
      },
      outcome: 'paid',
      ...over,
    },
    head,
  );
}
