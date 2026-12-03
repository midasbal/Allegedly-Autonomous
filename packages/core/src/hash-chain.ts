import { canonicalHash } from './canonical-json.js';

// A hash-chained, append-only log. Each entry is a JSON object with a `seq` (a decimal string, from "1", with no gap), a `prev`
// (the `hash` of the entry before it; 64 zeros for the first) and a `hash`: the SHA-256 of the RFC 8785 canonical form of the entry
// WITHOUT its hash. So changing, removing, inserting or reordering any entry changes every hash after it. The seller's receipt
// log (receipt-log.ts) and the paying agent's log (agent-log.ts) are two shapes of this one construction.
//
// What a chain proves: the entries are what they were when the last head was made, in this order. What it does NOT prove: that
// the log holds every receipt or every payment. That is for whoever holds the other side (the agent's own log, see audit.ts).

/** The `prev` of the first entry. */
export const CHAIN_GENESIS = '0'.repeat(64);

export const DECIMAL = /^(0|[1-9][0-9]{0,18})$/;
export const HEX64 = /^[0-9a-f]{64}$/;

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The hash of an entry: SHA-256 of the canonical form of the entry without its `hash`. */
export function chainEntryHash(entry: Record<string, unknown>): string {
  const { hash: _hash, ...rest } = entry;
  return canonicalHash(rest);
}

/** An entry built on top of `prev`: its seq, prev and hash are set here. */
export function buildChainEntry<E extends Record<string, unknown>>(
  fields: E,
  seq: string,
  prev: string,
): E & { seq: string; prev: string; hash: string } {
  const body = { ...fields, seq, prev };
  return { ...body, hash: chainEntryHash(body) };
}

/** The seq that follows `seq` ("1" after nothing). */
export const nextSeq = (seq: string | null): string => (seq === null ? '1' : String(BigInt(seq) + 1n));

export interface ChainBreak {
  /** The position of the entry in the list the verifier was given, from 0. */
  index: number;
  /** Its seq as written, or null when it has none. */
  seq: string | null;
  reason: ChainBreakReason;
}

export type ChainBreakReason =
  | 'not_json'
  | 'entry_malformed'
  | 'seq_not_contiguous'
  | 'prev_mismatch'
  | 'hash_mismatch'
  | 'receipt_id_repeated'
  | 'settlement_without_receipt'
  | 'settlement_repeated';

export type ChainVerification =
  | { ok: true; count: number; head: { seq: string; hash: string } | null }
  | { ok: false; count: number; break: ChainBreak };

/**
 * Checks a list of entries, in order, and names the FIRST entry that breaks. `shape` judges one entry's own fields (and returns
 * the reason it is malformed, or null). `firstPrev` and `firstSeq` let a segment that does not start at the beginning of a log be
 * checked on its own: it must start where it says it does, and it is then chained from there.
 */
export function verifyHashChain(
  entries: readonly unknown[],
  shape: (entry: Record<string, unknown>) => boolean,
  options: { firstPrev?: string; firstSeq?: string } = {},
): ChainVerification {
  let prev = options.firstPrev ?? CHAIN_GENESIS;
  let seq = options.firstSeq ?? '1';
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!isRecord(entry) || !shape(entry)) {
      const seqText = isRecord(entry) && typeof entry['seq'] === 'string' ? entry['seq'] : null;
      return { ok: false, count: index, break: { index, seq: seqText, reason: 'entry_malformed' } };
    }
    const at = entry['seq'] as string;
    if (at !== seq)
      return { ok: false, count: index, break: { index, seq: at, reason: 'seq_not_contiguous' } };
    if (entry['prev'] !== prev)
      return { ok: false, count: index, break: { index, seq: at, reason: 'prev_mismatch' } };
    if (entry['hash'] !== chainEntryHash(entry))
      return { ok: false, count: index, break: { index, seq: at, reason: 'hash_mismatch' } };
    prev = entry['hash'] as string;
    seq = nextSeq(at);
  }
  const last = entries[entries.length - 1];
  return {
    ok: true,
    count: entries.length,
    head: isRecord(last) ? { seq: last['seq'] as string, hash: last['hash'] as string } : null,
  };
}
