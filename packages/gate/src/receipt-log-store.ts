import { join } from 'node:path';
import {
  isReceiptLogEntry,
  type AnyReceipt,
  type ReceiptLogEntry,
  type ReceiptLogKind,
  type Settlement,
} from '@allegedly-autonomous/core';
import { FileChainLog } from './chain-log.js';
import {
  FileReceiptStore,
  type FileReceiptStoreOptions,
  type ReceiptStore,
  type StoredReceipt,
} from './store.js';

/** The names of the files the log keeps beside the receipt store. */
export const RECEIPT_LOG_FILENAME = 'receipt-log.jsonl';
export const ANCHORS_FILENAME = 'log-anchors.jsonl';

export type ReceiptLog = FileChainLog<ReceiptLogEntry>;

export async function openReceiptLog(path: string, options: { maxBytes?: number } = {}): Promise<ReceiptLog> {
  return FileChainLog.open<ReceiptLogEntry>(path, isReceiptLogEntry, options);
}

const entryFields = (kind: ReceiptLogKind, receiptId: string, atUnix: number) => ({
  kind,
  receiptId,
  recordedAtUnix: String(Math.max(0, Math.floor(atUnix))),
});

/**
 * A receipt store that keeps a hash-chained log of what it stores, beside it. One entry for every receipt the store keeps and one
 * for every settlement addendum attached to one. The log holds ids and hashes, never a receipt body. Stores are written first and
 * the log second, one append at a time, so a crash between the two can leave a receipt that is stored and not logged: on open that
 * is repaired (the missing entries are appended, and counted in `recovered`). If the log cannot be written the store stops taking
 * appends rather than keep receipts the log does not know of.
 */
export class LoggedReceiptStore implements ReceiptStore {
  private tail: Promise<unknown> = Promise.resolve();
  private failed = false;

  private constructor(
    private readonly inner: FileReceiptStore,
    readonly log: ReceiptLog,
    /** How many receipt and settlement entries were appended on open for receipts that were stored and not logged. */
    readonly recovered: number,
    private readonly onLogged: ((entry: ReceiptLogEntry) => void) | undefined,
  ) {}

  /**
   * `onLogged` is called, after the entry is durable, with every entry the store appends while it runs (not with the ones appended
   * on open to repair a crash). It must not throw, and anything slow it starts runs in the background: the seller anchors the
   * head every N entries from here.
   */
  static async open(
    options: FileReceiptStoreOptions & { logMaxBytes?: number; onLogged?: (entry: ReceiptLogEntry) => void },
  ): Promise<LoggedReceiptStore> {
    const inner = await FileReceiptStore.open(options);
    const log = await openReceiptLog(join(options.dir, RECEIPT_LOG_FILENAME), {
      ...(options.logMaxBytes !== undefined ? { maxBytes: options.logMaxBytes } : {}),
    });
    const logged = new Set<string>();
    const settled = new Set<string>();
    for (const entry of log.entries()) (entry.kind === 'receipt' ? logged : settled).add(entry.receiptId);
    let recovered = 0;
    for (const stored of inner.snapshot()) {
      if (!logged.has(stored.id)) {
        await log.append(entryFields('receipt', stored.id, stored.at));
        recovered += 1;
      }
      if (stored.settled && !settled.has(stored.id)) {
        await log.append(entryFields('settlement', stored.id, stored.at));
        recovered += 1;
      }
    }
    return new LoggedReceiptStore(inner, log, recovered, options.onLogged);
  }

  get skippedOnOpen(): number {
    return this.inner.skippedOnOpen;
  }

  async close(): Promise<void> {
    await this.tail.catch(() => undefined);
    await this.inner.close();
    await this.log.close();
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      if (this.failed) throw new Error('the receipt log failed earlier: restart to repair it');
      return work();
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  appendReceipt(receipt: AnyReceipt, atUnix: number, options: { lowPriority?: boolean } = {}): Promise<void> {
    return this.serial(async () => {
      const known = (await this.inner.get(receipt.id)) !== undefined;
      await this.inner.appendReceipt(receipt, atUnix, options);
      if (known) return;
      try {
        this.notify(await this.log.append(entryFields('receipt', receipt.id, atUnix)));
      } catch (error) {
        this.failed = true;
        throw error;
      }
    });
  }

  private notify(entry: ReceiptLogEntry): void {
    try {
      this.onLogged?.(entry);
    } catch {
      // a listener's failure is its own: the entry is durable
    }
  }

  appendSettlement(receiptId: string, settlement: Settlement, atUnix: number): Promise<void> {
    return this.serial(async () => {
      const before = await this.inner.get(receiptId);
      await this.inner.appendSettlement(receiptId, settlement, atUnix);
      if (before === undefined || before.receipt.settlement !== undefined) return;
      try {
        this.notify(await this.log.append(entryFields('settlement', receiptId, atUnix)));
      } catch (error) {
        this.failed = true;
        throw error;
      }
    });
  }

  get(id: string): Promise<StoredReceipt | undefined> {
    return this.inner.get(id);
  }

  list(options: { limit: number; before?: string }): Promise<StoredReceipt[]> {
    return this.inner.list(options);
  }
}
