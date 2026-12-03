import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseJsonLines } from './receipt-log.js';
import { receiptId } from './receipt.js';
import { validateReceipt } from './receipt-validate.js';
import type { Settlement } from './types.js';
import type { AnyReceipt } from './types-v2.js';

// Node only. Reads what a seller keeps on disk, for a person or a tool that holds a copy of its data directory: the receipts of the
// receipt store (receipts.jsonl), the receipt log (receipt-log.jsonl) and the anchors file (log-anchors.jsonl). It writes nothing.
// A receipt line that does not parse, or whose id is not the hash of its body, is skipped and counted, never trusted.

export const RECEIPTS_FILE = 'receipts.jsonl';
export const RECEIPT_LOG_FILE = 'receipt-log.jsonl';
export const ANCHORS_FILE = 'log-anchors.jsonl';
/** The largest file this reads, in bytes. */
export const MAX_STORE_FILE_BYTES = 256 * 1024 * 1024;

export interface StoreContents {
  /** The directory that holds the files. */
  dir: string;
  /** Every receipt, in the order it was stored, with its settlement addendum attached. */
  receipts: AnyReceipt[];
  skippedLines: number;
  /** The log as JSON values, unverified (null when the seller keeps no log). */
  logEntries: unknown[] | null;
  /** The anchors file as JSON values, unverified ([] when there is none). */
  anchors: unknown[];
}

async function readBounded(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    if (info.size > MAX_STORE_FILE_BYTES) throw new Error(`${path} is too large to read`);
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The directory of the receipt files: the one given, or its `receipts` child (the data directory the seller was started with). */
async function storeDirOf(dir: string): Promise<string> {
  for (const candidate of [dir, join(dir, 'receipts')]) {
    if ((await readBounded(join(candidate, RECEIPTS_FILE))) !== null) return candidate;
  }
  throw new Error(`no ${RECEIPTS_FILE} in ${dir} or in ${join(dir, 'receipts')}`);
}

export async function readReceiptStoreDir(dir: string): Promise<StoreContents> {
  const where = await storeDirOf(dir);
  const text = (await readBounded(join(where, RECEIPTS_FILE)))!;
  const order: string[] = [];
  const byId = new Map<string, AnyReceipt>();
  const settlements = new Map<string, Settlement>();
  let skipped = 0;
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  for (const raw of lines) {
    try {
      const line = JSON.parse(raw) as {
        kind?: string;
        receipt?: AnyReceipt;
        id?: string;
        settlement?: Settlement;
      };
      if (line.kind === 'receipt' && line.receipt !== undefined) {
        if (validateReceipt(line.receipt).length > 0 || receiptId(line.receipt.body) !== line.receipt.id)
          throw new Error('bad receipt');
        if (!byId.has(line.receipt.id)) {
          byId.set(line.receipt.id, line.receipt);
          order.push(line.receipt.id);
        }
      } else if (line.kind === 'settlement' && line.id !== undefined && line.settlement !== undefined) {
        if (!byId.has(line.id)) throw new Error('bad settlement');
        settlements.set(line.id, line.settlement);
      } else throw new Error('unknown line');
    } catch {
      skipped += 1;
    }
  }
  const receipts = order.map((id) => {
    const receipt = byId.get(id)!;
    const settlement = settlements.get(id);
    return settlement === undefined ? receipt : ({ ...receipt, settlement } as AnyReceipt);
  });
  const logText = await readBounded(join(where, RECEIPT_LOG_FILE));
  const anchorsText = await readBounded(join(where, ANCHORS_FILE));
  const parse = (t: string | null, what: string): unknown[] | null => {
    if (t === null) return null;
    const parsed = parseJsonLines(t);
    if (!parsed.ok) throw new Error(`${what}: line ${parsed.line + 1} is not JSON`);
    return parsed.values;
  };
  return {
    dir: where,
    receipts,
    skippedLines: skipped,
    logEntries: parse(logText, RECEIPT_LOG_FILE),
    anchors: parse(anchorsText, ANCHORS_FILE) ?? [],
  };
}

/** Reads a JSON Lines file, bounded. Returns null when it does not exist. */
export async function readJsonLinesFile(path: string): Promise<unknown[] | null> {
  const text = await readBounded(path);
  if (text === null) return null;
  const parsed = parseJsonLines(text);
  if (!parsed.ok) throw new Error(`${path}: line ${parsed.line + 1} is not JSON`);
  return parsed.values;
}
