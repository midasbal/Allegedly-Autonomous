import type { AgentLogEntry } from './agent-log.js';
import { isRecord } from './hash-chain.js';
import { isPublishable } from './publishable.js';
import { receiptId, verifyRecorderSignature } from './receipt.js';
import { validateReceipt } from './receipt-validate.js';
import type { AnyReceipt } from './types-v2.js';

// The audit: the paying agent's own log held against a seller's receipts. A seller's receipt log proves its entries were not
// changed after an anchor; it cannot show that a receipt was never logged. The agent can: it wrote an entry for the payment
// before it returned, and it holds the receipt id and the settlement transaction the seller's response gave. So for every
// payment the agent made, the seller must be able to produce a receipt that exists, is its own (recorder signature), replays,
// and says what the agent says happened. A settled payment the seller cannot produce a receipt for is an OMISSION.

export type AuditStatus =
  | 'ok'
  /** The receipt exists and agrees, and is still held back (its authorization is live): it is not public yet, and not missing. */
  | 'pending'
  /** A settled payment, and the seller has no receipt for it. */
  | 'omission'
  /** A receipt id the seller gave, and no receipt behind it, for a payment that did not settle. */
  | 'missing_receipt'
  | 'disagrees'
  | 'invalid_receipt'
  | 'not_replayable'
  /** The seller could not be reached or answered with an error: nothing can be said about this entry. */
  | 'unreachable'
  /** The agent made no payment (it declined to sign, or the seller refused), and holds no receipt id: nothing to audit. */
  | 'no_payment';

export interface AuditFinding {
  seq: string;
  status: AuditStatus;
  receiptId: string | null;
  settlementTx: string | null;
  detail: string;
}

export interface AuditReport {
  seller: string;
  entries: number;
  entriesForSeller: number;
  findings: AuditFinding[];
  counts: Record<AuditStatus, number>;
  /**
   * True when at least one entry is for this seller and no finding is an omission, a missing receipt, a disagreement, an invalid or
   * non-replaying receipt, or unreachable. An audit that matched no entry is not ok: it audited nothing.
   */
  ok: boolean;
}

export interface AuditDeps {
  /** The seller's origin, normalized (`https://host`, `http://host:port`). */
  origin: string;
  /** GET /receipts/<id>. A network failure rejects; any HTTP answer resolves. */
  fetchReceipt(id: string): Promise<{ status: number; json?: unknown }>;
  nowUnix: number;
  /** Replays a receipt against the chain. Absent offline: the replay is then not done, and the report says so. */
  replay?(receipt: AnyReceipt): Promise<{ ok: boolean; failed: string[] }>;
}

const BAD: readonly AuditStatus[] = [
  'omission',
  'missing_receipt',
  'disagrees',
  'invalid_receipt',
  'not_replayable',
  'unreachable',
];

const sameText = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if (a === null || a === undefined || b === null || b === undefined) return a === b;
  return a.startsWith('0x') || b.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
};

/**
 * What a receipt says that the agent's entry says differently. Empty when they agree. It compares the payer, the payee, the
 * amount, the asset, the rail and the settlement transaction: the facts of the payment the agent is the other party to.
 */
export function compareReceiptToAgentEntry(receipt: AnyReceipt, entry: AgentLogEntry): string[] {
  const out: string[] = [];
  if (receipt.v !== '2') return ['receipt_version'];
  const body = receipt.body as unknown as Record<string, any>;
  const requirements = (body['payment']?.requirements ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const payer = text(body['payer']?.address);
  if (entry.payer !== null && !sameText(payer, entry.payer)) out.push('payer');
  if (entry.payTo !== null && !sameText(text(requirements['payTo']), entry.payTo)) out.push('payTo');
  if (entry.amount !== null && text(requirements['amount']) !== entry.amount) out.push('amount');
  if (entry.asset !== null && !sameText(text(requirements['asset']), entry.asset)) out.push('asset');
  const network = text(requirements['network']);
  if (entry.rail !== null) {
    const rail = network?.startsWith('ccd:') ? 'ccd' : network?.startsWith('eip155:') ? 'evm' : null;
    if (rail !== entry.rail) out.push('rail');
  }
  if (entry.settlementTx !== null) {
    const settled = receipt.settlement?.transactionHash ?? null;
    if (!sameText(settled, entry.settlementTx)) out.push('settlement');
  }
  return out;
}

const EMPTY_COUNTS = (): Record<AuditStatus, number> => ({
  ok: 0,
  pending: 0,
  omission: 0,
  missing_receipt: 0,
  disagrees: 0,
  invalid_receipt: 0,
  not_replayable: 0,
  unreachable: 0,
  no_payment: 0,
});

/** Audits the entries of one seller. The entries are those of a log that verified; the caller checks that first. */
export async function auditAgentEntries(
  entries: readonly AgentLogEntry[],
  deps: AuditDeps,
): Promise<AuditReport> {
  const mine = entries.filter((e) => e.sellerOrigin === deps.origin);
  const findings: AuditFinding[] = [];
  const counts = EMPTY_COUNTS();
  for (const entry of mine) {
    const add = (status: AuditStatus, detail: string): void => {
      counts[status] += 1;
      findings.push({
        seq: entry.seq,
        status,
        receiptId: entry.receiptIdHeader,
        settlementTx: entry.settlementTx,
        detail,
      });
    };
    const settled = entry.settlementTx !== null;
    if (entry.receiptIdHeader === null) {
      if (settled) add('omission', 'a settled payment, and the seller named no receipt for it');
      else add('no_payment', `the agent's outcome was ${entry.outcome}, and holds no receipt id`);
      continue;
    }
    let answer: { status: number; json?: unknown };
    try {
      answer = await deps.fetchReceipt(entry.receiptIdHeader);
    } catch {
      add('unreachable', 'the seller could not be reached');
      continue;
    }
    if (answer.status === 404) {
      if (settled) add('omission', 'a settled payment, and the seller has no receipt for the id it named');
      else add('missing_receipt', 'the seller named a receipt id it does not hold');
      continue;
    }
    if (answer.status !== 200 || !isRecord(answer.json)) {
      add('unreachable', `the seller answered ${answer.status}`);
      continue;
    }
    const receipt = answer.json as unknown as AnyReceipt;
    const problems = validateReceipt(receipt);
    if (problems.length > 0) {
      add('invalid_receipt', `the receipt is not well formed: ${problems[0]!.slice(0, 120)}`);
      continue;
    }
    if (receipt.id !== entry.receiptIdHeader || receiptId(receipt.body) !== receipt.id) {
      add('invalid_receipt', 'the receipt id is not the hash of its body, or is not the id asked for');
      continue;
    }
    const signature = await verifyRecorderSignature(receipt);
    if (!signature.present || !signature.ok) {
      add('invalid_receipt', 'the receipt carries no valid recorder signature');
      continue;
    }
    const differences = compareReceiptToAgentEntry(receipt, entry);
    if (differences.length > 0) {
      add('disagrees', `the receipt differs from the agent's entry in: ${differences.join(', ')}`);
      continue;
    }
    if (deps.replay !== undefined) {
      const replayed = await deps.replay(receipt);
      if (!replayed.ok) {
        add('not_replayable', `the replay failed: ${replayed.failed.join(', ')}`);
        continue;
      }
    }
    if (!isPublishable(receipt, deps.nowUnix)) {
      add('pending', 'the receipt exists and agrees; it is held back while its authorization is live');
      continue;
    }
    add(
      'ok',
      deps.replay === undefined
        ? 'the receipt exists and agrees (not replayed: offline)'
        : 'the receipt exists, replays and agrees',
    );
  }
  return {
    seller: deps.origin,
    entries: entries.length,
    entriesForSeller: mine.length,
    findings,
    counts,
    // an audit that looked at nothing has shown nothing: it does not pass (the seller's origin may be spelled differently from the
    // one the agent wrote down, and a pass would then be a false assurance)
    ok: mine.length > 0 && BAD.every((s) => counts[s] === 0),
  };
}
