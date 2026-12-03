import { AccountAddress } from '@concordium/web-sdk';
import { bytesToHex, hexToBytes, utf8 } from './bytes.js';
import type { TransactionRecord } from './chain/reader.js';
import {
  CHAIN_GENESIS,
  DECIMAL,
  HEX64,
  buildChainEntry,
  isRecord,
  verifyHashChain,
  type ChainBreak,
  type ChainVerification,
} from './hash-chain.js';

// The seller's receipt log: an append-only sidecar beside the receipt store. One entry for every receipt the store keeps and one
// for every settlement addendum attached to one. It holds IDS and HASHES only, never a receipt body, so the whole log can be
// published at any time without releasing the live authorization a receipt of a payment in flight carries.
//
// What an anchored log proves: that the entries up to each anchor existed, in this order, by the block of the anchor
// transaction, and were not altered or reordered afterwards. What it does NOT prove: that the log is COMPLETE. A seller can leave
// a receipt out before it ever logs it; nothing in the log or the anchors shows that. That is what the paying agent's own log
// and the audit are for (agent-log.ts, audit.ts).

export const RECEIPT_LOG_KINDS = ['receipt', 'settlement'] as const;
export type ReceiptLogKind = (typeof RECEIPT_LOG_KINDS)[number];

export interface ReceiptLogEntry {
  seq: string;
  kind: ReceiptLogKind;
  receiptId: string;
  recordedAtUnix: string;
  prev: string;
  hash: string;
}

const ENTRY_KEYS = ['seq', 'kind', 'receiptId', 'recordedAtUnix', 'prev', 'hash'];
const sameKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((k) => k in value);

/** Whether one entry has exactly the fields of a log entry, each in its exact form. */
export function isReceiptLogEntry(entry: Record<string, unknown>): boolean {
  return (
    sameKeys(entry, ENTRY_KEYS) &&
    typeof entry['seq'] === 'string' &&
    DECIMAL.test(entry['seq']) &&
    entry['seq'] !== '0' &&
    (entry['kind'] === 'receipt' || entry['kind'] === 'settlement') &&
    typeof entry['receiptId'] === 'string' &&
    HEX64.test(entry['receiptId']) &&
    typeof entry['recordedAtUnix'] === 'string' &&
    DECIMAL.test(entry['recordedAtUnix']) &&
    typeof entry['prev'] === 'string' &&
    HEX64.test(entry['prev']) &&
    typeof entry['hash'] === 'string' &&
    HEX64.test(entry['hash'])
  );
}

/** The next entry of a log whose head is `head` (null for an empty log). */
export function buildReceiptLogEntry(
  fields: { kind: ReceiptLogKind; receiptId: string; recordedAtUnix: string },
  head: { seq: string; hash: string } | null,
): ReceiptLogEntry {
  const seq = head === null ? '1' : String(BigInt(head.seq) + 1n);
  return buildChainEntry(fields, seq, head === null ? CHAIN_GENESIS : head.hash) as ReceiptLogEntry;
}

/**
 * Checks a receipt log offline: the chain of hashes, contiguous seqs, every field well formed (every receipt id too), and the
 * meaning of the entries: a receipt appears once, a settlement names a receipt logged before it, and appears once. The first
 * entry that breaks is named. A segment (a bundle holds one) is checked from where it says it starts, and does not need the
 * receipt of a settlement to be inside it.
 */
export function verifyReceiptLog(
  entries: readonly unknown[],
  options: { firstPrev?: string; firstSeq?: string; segment?: boolean } = {},
): ChainVerification {
  const chain = verifyHashChain(entries, isReceiptLogEntry, options);
  const limit = chain.ok ? entries.length : chain.break.index;
  const receipts = new Set<string>();
  const settled = new Set<string>();
  for (let index = 0; index < limit; index++) {
    const entry = entries[index] as ReceiptLogEntry;
    const fail = (reason: ChainBreak['reason']): ChainVerification => ({
      ok: false,
      count: index,
      break: { index, seq: entry.seq, reason },
    });
    if (entry.kind === 'receipt') {
      if (receipts.has(entry.receiptId)) return fail('receipt_id_repeated');
      receipts.add(entry.receiptId);
    } else {
      if (options.segment !== true && !receipts.has(entry.receiptId))
        return fail('settlement_without_receipt');
      if (settled.has(entry.receiptId)) return fail('settlement_repeated');
      settled.add(entry.receiptId);
    }
  }
  return chain;
}

/** Parses a JSON Lines text into entries, naming the first line that is not JSON. Blank lines are not allowed except the last. */
export function parseJsonLines(text: string): { ok: true; values: unknown[] } | { ok: false; line: number } {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const values: unknown[] = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      values.push(JSON.parse(lines[i]!) as unknown);
    } catch {
      return { ok: false, line: i };
    }
  }
  return { ok: true, values };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Anchors: the head of the log, written to Concordium in a register-data transaction from the seller's own account.

/** The largest seq an anchor carries: 19 decimal digits, like every number in these formats. A log never gets near it. */
const MAX_SEQ = 9_999_999_999_999_999_999n;
/** The version tag at the start of an anchor. */
export const ANCHOR_TAG = 'aa-log/v1';
/**
 * An anchor is exactly 81 bytes: the 9 ASCII bytes of the tag `aa-log/v1`, the 32 bytes of the seller's account address, the
 * 8 bytes of the log's seq as a big-endian unsigned integer, and the 32 bytes of the head hash. The register-data limit is 256
 * bytes (the SDK's DataBlob says so and refuses more), so an anchor uses under a third of it, and a future version has room.
 */
export const ANCHOR_BYTES = 9 + 32 + 8 + 32;
/** The most a register-data transaction may carry, in bytes (SDK 12.1.0, DataBlob). */
export const REGISTER_DATA_MAX_BYTES = 256;

export interface AnchorClaim {
  seller: string;
  seq: string;
  head: string;
}

export function encodeLogAnchor(claim: AnchorClaim): Uint8Array {
  if (!DECIMAL.test(claim.seq) || BigInt(claim.seq) < 1n || BigInt(claim.seq) > MAX_SEQ)
    throw new Error('an anchor needs a seq from 1 to 9999999999999999999 (19 digits)');
  if (!HEX64.test(claim.head)) throw new Error('an anchor needs a head hash of 64 lowercase hex characters');
  const account = AccountAddress.fromBase58(claim.seller).decodedAddress;
  if (account.length !== 32) throw new Error('an account address is 32 bytes');
  const out = new Uint8Array(ANCHOR_BYTES);
  out.set(utf8(ANCHOR_TAG), 0);
  out.set(account, 9);
  new DataView(out.buffer).setBigUint64(41, BigInt(claim.seq), false);
  out.set(hexToBytes(claim.head), 49);
  return out;
}

/** Reads an anchor, strictly: exactly 81 bytes, the tag, a seq of at least 1. Null for anything else. */
export function decodeLogAnchor(bytes: Uint8Array): AnchorClaim | null {
  if (bytes.length !== ANCHOR_BYTES) return null;
  const tag = new TextDecoder().decode(bytes.subarray(0, 9));
  if (tag !== ANCHOR_TAG) return null;
  const seq = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(41, false);
  // the same bound as every decimal in these formats (19 digits): a seq past it is not one this software could have written
  if (seq < 1n || seq > MAX_SEQ) return null;
  try {
    const seller = AccountAddress.fromBuffer(bytes.slice(9, 41).buffer as ArrayBuffer).address;
    return { seller, seq: seq.toString(), head: bytesToHex(bytes.subarray(49, 81)) };
  } catch {
    return null;
  }
}

/** The bytes of the data a register-data transaction carries, from the hex a node reports (with or without a length prefix). */
export function anchorBytesOfEventHex(hex: string): Uint8Array | null {
  if (!/^([0-9a-f]{2})*$/.test(hex)) return null;
  const bytes = hexToBytes(hex);
  if (bytes.length === ANCHOR_BYTES) return bytes;
  // some encodings of the event write the data with a 2-byte big-endian length in front of it
  if (bytes.length === ANCHOR_BYTES + 2 && bytes[0] === 0 && bytes[1] === ANCHOR_BYTES)
    return bytes.subarray(2);
  return null;
}

/** One line of the seller's anchors file. */
export interface AnchorRecord {
  /** The register-data transaction, 64 hex characters. */
  txHash: string;
  /** The block it was finalized in. */
  block: string;
  seq: string;
  head: string;
  /** The seller's account, which sent the transaction. */
  seller: string;
  /** When the seller recorded it, in unix seconds. */
  atUnix: string;
}

const ANCHOR_KEYS = ['txHash', 'block', 'seq', 'head', 'seller', 'atUnix'];
const canonicalAccount = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length > 60) return false;
  try {
    return AccountAddress.fromBase58(v).address === v;
  } catch {
    return false;
  }
};

export function parseAnchorRecord(value: unknown): AnchorRecord | null {
  if (!isRecord(value) || !sameKeys(value, ANCHOR_KEYS)) return null;
  const { txHash, block, seq, head, seller, atUnix } = value;
  if (
    typeof txHash !== 'string' ||
    !HEX64.test(txHash) ||
    typeof block !== 'string' ||
    !HEX64.test(block) ||
    typeof seq !== 'string' ||
    !DECIMAL.test(seq) ||
    seq === '0' ||
    typeof head !== 'string' ||
    !HEX64.test(head) ||
    !canonicalAccount(seller) ||
    typeof atUnix !== 'string' ||
    !DECIMAL.test(atUnix)
  )
    return null;
  return { txHash, block, seq, head, seller, atUnix };
}

export type AnchorReason =
  | 'anchor_malformed'
  | 'anchor_seq_not_in_log'
  | 'anchor_head_not_in_log'
  | 'anchor_tx_not_found'
  | 'anchor_tx_not_finalized'
  | 'anchor_tx_failed'
  | 'anchor_tx_not_register_data'
  | 'anchor_sender_mismatch'
  | 'anchor_data_missing'
  | 'anchor_data_malformed'
  | 'anchor_data_mismatch'
  | 'anchor_block_mismatch';

export interface AnchorProblem {
  /** The position of the anchor in the list, from 0. */
  index: number;
  seq: string | null;
  reason: AnchorReason;
}

/** Whether each anchor's head is the hash of the log's entry at the anchor's seq (offline). The first that is not is named. */
export function verifyAnchorsOffline(
  entries: readonly ReceiptLogEntry[],
  anchors: readonly unknown[],
): AnchorProblem | null {
  const bySeq = new Map(entries.map((e) => [e.seq, e.hash]));
  for (let index = 0; index < anchors.length; index++) {
    const anchor = parseAnchorRecord(anchors[index]);
    if (anchor === null) {
      const raw = anchors[index];
      return {
        index,
        seq: isRecord(raw) && typeof raw['seq'] === 'string' ? raw['seq'] : null,
        reason: 'anchor_malformed',
      };
    }
    const hash = bySeq.get(anchor.seq);
    if (hash === undefined) return { index, seq: anchor.seq, reason: 'anchor_seq_not_in_log' };
    if (hash !== anchor.head) return { index, seq: anchor.seq, reason: 'anchor_head_not_in_log' };
  }
  return null;
}

/**
 * Every anchor against the node: the transaction exists, is FINALIZED and succeeded, is a register-data transaction SENT BY the
 * seller account the anchor claims, carries exactly the claimed seller, seq and head, was finalized in the block the anchor names,
 * and the log's entry at that seq has that hash. The first anchor that fails is named. Node answers are not signed: this is only
 * as good as the node the reader talks to.
 */
export async function verifyAnchorsOnline(
  entries: readonly ReceiptLogEntry[],
  anchors: readonly unknown[],
  reader: { transactionByHash?(hash: string): Promise<TransactionRecord | null> },
): Promise<AnchorProblem | null> {
  const offline = verifyAnchorsOffline(entries, anchors);
  if (offline !== null) return offline;
  if (anchors.length > 0 && reader.transactionByHash === undefined)
    throw new Error('this reader cannot read transactions');
  for (let index = 0; index < anchors.length; index++) {
    const anchor = parseAnchorRecord(anchors[index])!;
    const fail = (reason: AnchorReason): AnchorProblem => ({ index, seq: anchor.seq, reason });
    const tx = await reader.transactionByHash!(anchor.txHash);
    if (tx === null) return fail('anchor_tx_not_found');
    if (!tx.finalized) return fail('anchor_tx_not_finalized');
    if (!tx.success) return fail('anchor_tx_failed');
    if (tx.type !== 'registerData') return fail('anchor_tx_not_register_data');
    if (tx.sender !== anchor.seller) return fail('anchor_sender_mismatch');
    if (tx.data === undefined || tx.data === null) return fail('anchor_data_missing');
    const bytes = anchorBytesOfEventHex(tx.data);
    const claim = bytes === null ? null : decodeLogAnchor(bytes);
    if (claim === null) return fail('anchor_data_malformed');
    if (claim.seller !== anchor.seller || claim.seq !== anchor.seq || claim.head !== anchor.head)
      return fail('anchor_data_mismatch');
    if (tx.blockHash !== anchor.block) return fail('anchor_block_mismatch');
  }
  return null;
}
