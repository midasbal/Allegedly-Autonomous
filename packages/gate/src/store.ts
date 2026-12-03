import { mkdir, open, readFile, truncate, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { receiptId, validateReceipt, type AnyReceipt, type Settlement } from '@allegedly-autonomous/core';

export interface StoredReceipt {
  receipt: AnyReceipt;
  /** When the gate stored it, in unix seconds. */
  recordedAtUnix: number;
}

/** Where a gate keeps the receipts it makes. An implementation must make a receipt durable before append resolves. */
export interface ReceiptStore {
  /** `lowPriority` marks a refusal: it may be turned away when the store is nearly full, so accepted payments still fit. */
  appendReceipt(receipt: AnyReceipt, atUnix: number, options?: { lowPriority?: boolean }): Promise<void>;
  /** Attaches the settlement addendum to a receipt that is already stored. The addendum is outside the receipt id. */
  appendSettlement(receiptId: string, settlement: Settlement, atUnix: number): Promise<void>;
  get(id: string): Promise<StoredReceipt | undefined>;
  /** Newest first. With `before`, only records stored earlier than that receipt are returned. */
  list(options: { limit: number; before?: string }): Promise<StoredReceipt[]>;
}

export class StoreFullError extends Error {
  constructor() {
    super('the receipt store is full');
  }
}

export interface FileReceiptStoreOptions {
  /** The directory that holds the log. It is created with mode 700, and the log with mode 600. */
  dir: string;
  /** The log refuses to grow past this many bytes. Default 64 MiB. */
  maxBytes?: number;
}

type Line =
  | { t: number; kind: 'receipt'; receipt: AnyReceipt }
  | { t: number; kind: 'settlement'; id: string; settlement: Settlement };

interface Entry {
  offset: number;
  length: number;
  at: number;
}

const HEX64 = /^[0-9a-f]{64}$/;
const SETTLEMENT_HASH = /^0x[0-9a-fA-F]{64}$/;
const CCD_SETTLEMENT_HASH = /^[0-9a-f]{64}$/;
const NETWORK = /^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,64}$/;
const NEWLINE = 0x0a;
/** Appends waiting behind the one being written. Past this, a new append is turned away instead of piling up in memory. */
const MAX_QUEUED_APPENDS = 256;
/** The share of the log that low-priority lines (refusals) may use. */
const LOW_PRIORITY_SHARE = 0.75;

function validSettlement(value: unknown): value is Settlement {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  if (typeof s['network'] !== 'string' || !NETWORK.test(s['network'])) return false;
  // a Concordium transaction hash has no 0x prefix
  const hash = s['network'].startsWith('ccd:') ? CCD_SETTLEMENT_HASH : SETTLEMENT_HASH;
  return typeof s['transactionHash'] === 'string' && hash.test(s['transactionHash']);
}

/**
 * An append-only log of receipts, one JSON object per line. Lines are never rewritten. A settlement addendum is
 * a later line that points at an earlier receipt. On open the log is read once to build an index. A line that
 * does not parse, or whose id does not match its body, is skipped and counted, never trusted.
 */
export class FileReceiptStore implements ReceiptStore {
  /** How many lines were skipped when the log was opened. */
  readonly skippedOnOpen: number;
  private tail: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private failed = false;

  private constructor(
    private readonly handle: FileHandle,
    private size: number,
    private readonly maxBytes: number,
    private readonly index: Map<string, Entry>,
    private readonly order: string[],
    private readonly settlements: Map<string, Settlement>,
    skipped: number,
  ) {
    this.skippedOnOpen = skipped;
  }

  static async open(options: FileReceiptStoreOptions): Promise<FileReceiptStore> {
    const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
    await mkdir(options.dir, { recursive: true, mode: 0o700 });
    const path = join(options.dir, 'receipts.jsonl');
    const handle = await open(path, 'a+', 0o600);
    let data: Buffer = await readFile(path);
    // A crash can leave a half-written last line. Cut it off so the next append starts on a fresh line.
    const lastNewline = data.lastIndexOf(NEWLINE);
    if (data.length > 0 && lastNewline !== data.length - 1) {
      data = data.subarray(0, lastNewline + 1);
      await truncate(path, data.length);
    }
    const index = new Map<string, Entry>();
    const order: string[] = [];
    const settlements = new Map<string, Settlement>();
    let skipped = 0;
    let start = 0;
    while (start < data.length) {
      const end = data.indexOf(NEWLINE, start);
      const raw = data.subarray(start, end);
      try {
        const line = JSON.parse(raw.toString('utf8')) as Line;
        if (line.kind === 'receipt') {
          const problems = validateReceipt(line.receipt);
          if (problems.length > 0 || receiptId(line.receipt.body) !== line.receipt.id)
            throw new Error('bad receipt');
          if (!index.has(line.receipt.id)) {
            index.set(line.receipt.id, { offset: start, length: raw.length, at: line.t });
            order.push(line.receipt.id);
          }
        } else if (line.kind === 'settlement') {
          if (!index.has(line.id) || !validSettlement(line.settlement)) throw new Error('bad settlement');
          settlements.set(line.id, line.settlement);
        } else {
          throw new Error('unknown line');
        }
      } catch {
        skipped += 1;
      }
      start = end + 1;
    }
    return new FileReceiptStore(handle, data.length, maxBytes, index, order, settlements, skipped);
  }

  async close(): Promise<void> {
    await this.tail.catch(() => undefined);
    await this.handle.close();
  }

  /** The receipts held, in the order they were stored: id, when stored, and whether a settlement addendum is attached. */
  snapshot(): { id: string; at: number; settled: boolean }[] {
    return this.order.map((id) => ({ id, at: this.index.get(id)!.at, settled: this.settlements.has(id) }));
  }

  appendReceipt(receipt: AnyReceipt, atUnix: number, options: { lowPriority?: boolean } = {}): Promise<void> {
    const problems = validateReceipt(receipt);
    if (problems.length > 0 || !HEX64.test(receipt.id) || receiptId(receipt.body) !== receipt.id) {
      return Promise.reject(new Error('refusing to store a malformed receipt'));
    }
    return this.enqueue(async () => {
      if (this.index.has(receipt.id)) return;
      const line = `${JSON.stringify({ t: atUnix, kind: 'receipt', receipt })}\n`;
      const offset = await this.write(line, options.lowPriority === true);
      this.index.set(receipt.id, { offset, length: Buffer.byteLength(line) - 1, at: atUnix });
      this.order.push(receipt.id);
    });
  }

  appendSettlement(id: string, settlement: Settlement, atUnix: number): Promise<void> {
    if (!validSettlement(settlement))
      return Promise.reject(new Error('refusing to store a malformed settlement'));
    return this.enqueue(async () => {
      if (!this.index.has(id)) throw new Error('no such receipt');
      await this.write(`${JSON.stringify({ t: atUnix, kind: 'settlement', id, settlement })}\n`);
      this.settlements.set(id, settlement);
    });
  }

  async get(id: string): Promise<StoredReceipt | undefined> {
    const entry = this.index.get(id);
    if (entry === undefined) return undefined;
    const buffer = Buffer.alloc(entry.length);
    await this.handle.read(buffer, 0, entry.length, entry.offset);
    const line = JSON.parse(buffer.toString('utf8')) as Extract<Line, { kind: 'receipt' }>;
    const settlement = this.settlements.get(id);
    return {
      receipt: settlement === undefined ? line.receipt : { ...line.receipt, settlement },
      recordedAtUnix: entry.at,
    };
  }

  async list(options: { limit: number; before?: string }): Promise<StoredReceipt[]> {
    const limit = Math.max(0, Math.min(100, Math.floor(options.limit)));
    let from = this.order.length;
    if (options.before !== undefined) {
      const at = this.order.lastIndexOf(options.before);
      if (at === -1) return [];
      from = at;
    }
    const out: StoredReceipt[] = [];
    for (let i = from - 1; i >= 0 && out.length < limit; i--) {
      const stored = await this.get(this.order[i]!);
      if (stored !== undefined) out.push(stored);
    }
    return out;
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    if (this.queued >= MAX_QUEUED_APPENDS) return Promise.reject(new StoreFullError());
    this.queued += 1;
    const run = this.tail.then(work, work).finally(() => void (this.queued -= 1));
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Appends one line durably and returns the offset it starts at. A low-priority line (a refusal) is turned away
   * once the log is three quarters full, so refusals made by strangers cannot use up the room that accepted
   * payments need. If the disk write itself fails, the store stops taking writes: a half-written line would make
   * every later offset wrong, and refusing payments is safer than serving the wrong receipt.
   */
  private async write(line: string, lowPriority = false): Promise<number> {
    if (this.failed) throw new Error('the receipt store failed earlier and must be restarted');
    const bytes = Buffer.byteLength(line);
    const limit = lowPriority ? Math.floor(this.maxBytes * LOW_PRIORITY_SHARE) : this.maxBytes;
    if (this.size + bytes > limit) throw new StoreFullError();
    const offset = this.size;
    try {
      await this.handle.appendFile(line);
      await this.handle.datasync();
    } catch (error) {
      this.failed = true;
      throw error;
    }
    this.size += bytes;
    return offset;
  }
}
