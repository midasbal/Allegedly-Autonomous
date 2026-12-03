import {
  CHAIN_GENESIS,
  DECIMAL,
  HEX64,
  buildChainEntry,
  isRecord,
  verifyHashChain,
  type ChainVerification,
} from './hash-chain.js';

// The paying agent's own log: the same hash chain as the seller's receipt log (hash-chain.ts), with one entry for every payment
// ATTEMPT: a payment the agent was asked for and either signed, or declined to sign. The agent writes the entry before it
// returns, so a seller that omits a receipt for a payment the agent made cannot also remove the agent's record that it paid.
// The audit (audit.ts) holds the seller's receipts against these entries.

export const AGENT_OUTCOMES = [
  'paid',
  'seller_refused',
  'payee_refused',
  'preflight_refused',
  'no_acceptable_requirement',
  'failed',
] as const;
export type AgentOutcome = (typeof AGENT_OUTCOMES)[number];

export interface AgentPayeeCheck {
  policy: 'off' | 'record' | 'require';
  checked: boolean;
  accountable: boolean;
  reason: string;
  owner: string | null;
  token: string | null;
  namespace: string | null;
  block: { height: string; hash: string } | null;
}

export interface AgentLogEntry {
  seq: string;
  /** The seller's origin, as `https://host` or `http://host:port`. */
  sellerOrigin: string;
  /** The receipt id the seller named in its response header, or null when it named none. */
  receiptIdHeader: string | null;
  /** The settlement transaction the seller's response reported, or null. */
  settlementTx: string | null;
  rail: 'evm' | 'ccd' | null;
  /** The paying key's address (EVM) or account (Concordium). */
  payer: string | null;
  payTo: string | null;
  /** In the atomic units of `asset`, a decimal string. */
  amount: string | null;
  asset: string | null;
  /** The finalized block the agent's payee check or preflight read at, or null when it read none. */
  block: { height: string; hash: string } | null;
  payeeCheck: AgentPayeeCheck;
  outcome: AgentOutcome;
  prev: string;
  hash: string;
}

const KEYS = [
  'seq',
  'sellerOrigin',
  'receiptIdHeader',
  'settlementTx',
  'rail',
  'payer',
  'payTo',
  'amount',
  'asset',
  'block',
  'payeeCheck',
  'outcome',
  'prev',
  'hash',
];
const PAYEE_KEYS = ['policy', 'checked', 'accountable', 'reason', 'owner', 'token', 'namespace', 'block'];
const ORIGIN = /^https?:\/\/[^/\s?#]{1,200}$/;
const SETTLEMENT_TX = /^(0x[0-9a-fA-F]{64}|[0-9a-f]{64})$/;
const SHORT = /^[\x20-\x7e]{0,200}$/;

const sameKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((k) => k in value);
const nullOr = (v: unknown, ok: (x: string) => boolean): boolean =>
  v === null || (typeof v === 'string' && ok(v));
const blockOk = (v: unknown): boolean =>
  v === null ||
  (isRecord(v) &&
    sameKeys(v, ['height', 'hash']) &&
    typeof v['height'] === 'string' &&
    DECIMAL.test(v['height']) &&
    typeof v['hash'] === 'string' &&
    HEX64.test(v['hash']));

export function isAgentPayeeCheck(v: unknown): v is AgentPayeeCheck {
  return (
    isRecord(v) &&
    sameKeys(v, PAYEE_KEYS) &&
    (v['policy'] === 'off' || v['policy'] === 'record' || v['policy'] === 'require') &&
    typeof v['checked'] === 'boolean' &&
    typeof v['accountable'] === 'boolean' &&
    typeof v['reason'] === 'string' &&
    SHORT.test(v['reason']) &&
    nullOr(v['owner'], (x) => SHORT.test(x)) &&
    nullOr(v['token'], (x) => SHORT.test(x)) &&
    nullOr(v['namespace'], (x) => SHORT.test(x)) &&
    blockOk(v['block'])
  );
}

/** Whether one entry has exactly the fields of an agent log entry, each in its exact form. */
export function isAgentLogEntry(entry: Record<string, unknown>): boolean {
  return (
    sameKeys(entry, KEYS) &&
    typeof entry['seq'] === 'string' &&
    DECIMAL.test(entry['seq']) &&
    entry['seq'] !== '0' &&
    typeof entry['sellerOrigin'] === 'string' &&
    ORIGIN.test(entry['sellerOrigin']) &&
    nullOr(entry['receiptIdHeader'], (x) => HEX64.test(x)) &&
    nullOr(entry['settlementTx'], (x) => SETTLEMENT_TX.test(x)) &&
    (entry['rail'] === null || entry['rail'] === 'evm' || entry['rail'] === 'ccd') &&
    nullOr(entry['payer'], (x) => SHORT.test(x) && x.length > 0) &&
    nullOr(entry['payTo'], (x) => SHORT.test(x) && x.length > 0) &&
    nullOr(entry['amount'], (x) => DECIMAL.test(x)) &&
    nullOr(entry['asset'], (x) => SHORT.test(x) && x.length > 0) &&
    blockOk(entry['block']) &&
    isAgentPayeeCheck(entry['payeeCheck']) &&
    (AGENT_OUTCOMES as readonly unknown[]).includes(entry['outcome']) &&
    typeof entry['prev'] === 'string' &&
    HEX64.test(entry['prev']) &&
    typeof entry['hash'] === 'string' &&
    HEX64.test(entry['hash'])
  );
}

export type AgentLogFields = Omit<AgentLogEntry, 'seq' | 'prev' | 'hash'>;

/** The next entry of a log whose head is `head` (null for an empty log). */
export function buildAgentLogEntry(
  fields: AgentLogFields,
  head: { seq: string; hash: string } | null,
): AgentLogEntry {
  const seq = head === null ? '1' : String(BigInt(head.seq) + 1n);
  return buildChainEntry(fields, seq, head === null ? CHAIN_GENESIS : head.hash) as unknown as AgentLogEntry;
}

/** Checks an agent log offline: the chain of hashes, contiguous seqs and every field. The first entry that breaks is named. */
export function verifyAgentLog(
  entries: readonly unknown[],
  options: { firstPrev?: string; firstSeq?: string } = {},
): ChainVerification {
  return verifyHashChain(entries, isAgentLogEntry, options);
}
