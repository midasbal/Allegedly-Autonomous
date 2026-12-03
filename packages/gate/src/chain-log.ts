import { mkdir, open, readFile, truncate, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { buildChainEntry, verifyHashChain, type ChainBreak } from '@allegedly-autonomous/core';

/** The file holds an entry that breaks the chain: the log is not appended to, and the break is named. */
export class ChainLogCorruptError extends Error {
  constructor(
    readonly path: string,
    readonly brk: ChainBreak,
  ) {
    super(`the log ${path} does not verify at entry ${brk.seq ?? `position ${brk.index}`}: ${brk.reason}`);
  }
}

export class ChainLogFullError extends Error {
  constructor() {
    super('the log is full');
  }
}

const NEWLINE = 0x0a;

/**
 * An append-only hash-chained log in one JSON Lines file (see hash-chain.ts for the construction). On open the whole file is read
 * and VERIFIED: a log that does not verify is not appended to, because a new entry on a broken chain would hide the break. A
 * half-written last line, which a crash can leave, is cut off. Every append is made durable (fsync) before it resolves, and
 * appends are written one at a time, in the order they were asked for. A failed write stops the log: a half-written line would
 * make every later entry wrong, so the log refuses to go on until it is reopened (and so re-verified).
 */
export class FileChainLog<E extends { seq: string; hash: string }> {
  private tail: Promise<unknown> = Promise.resolve();
  private failed = false;

  private constructor(
    readonly path: string,
    private readonly handle: FileHandle,
    private size: number,
    private readonly maxBytes: number,
    private readonly list: E[],
  ) {}

  static async open<E extends { seq: string; hash: string }>(
    path: string,
    shape: (entry: Record<string, unknown>) => boolean,
    options: { maxBytes?: number } = {},
  ): Promise<FileChainLog<E>> {
    const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const handle = await open(path, 'a+', 0o600);
    let data: Buffer = await readFile(path);
    const lastNewline = data.lastIndexOf(NEWLINE);
    if (data.length > 0 && lastNewline !== data.length - 1) {
      data = data.subarray(0, lastNewline + 1);
      await truncate(path, data.length);
    }
    const entries: unknown[] = [];
    const text = data.toString('utf8');
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    for (let index = 0; index < lines.length; index++) {
      try {
        entries.push(JSON.parse(lines[index]!) as unknown);
      } catch {
        await handle.close();
        throw new ChainLogCorruptError(path, { index, seq: null, reason: 'not_json' });
      }
    }
    const verified = verifyHashChain(entries, shape);
    if (!verified.ok) {
      await handle.close();
      throw new ChainLogCorruptError(path, verified.break);
    }
    return new FileChainLog<E>(path, handle, data.length, maxBytes, entries as E[]);
  }

  /** The head: the last entry's seq and hash, or null for an empty log. */
  head(): { seq: string; hash: string } | null {
    const last = this.list[this.list.length - 1];
    return last === undefined ? null : { seq: last.seq, hash: last.hash };
  }

  get length(): number {
    return this.list.length;
  }

  entries(): readonly E[] {
    return this.list;
  }

  /** Appends one entry built on the head, durably, and returns it. */
  append(fields: Record<string, unknown>): Promise<E> {
    const run = this.tail.then(async () => {
      if (this.failed) throw new Error('the log failed earlier and must be reopened');
      const head = this.head();
      const seq = head === null ? '1' : String(BigInt(head.seq) + 1n);
      const entry = buildChainEntry(fields, seq, head === null ? '0'.repeat(64) : head.hash) as unknown as E;
      const line = `${JSON.stringify(entry)}\n`;
      const bytes = Buffer.byteLength(line);
      if (this.size + bytes > this.maxBytes) throw new ChainLogFullError();
      try {
        await this.handle.appendFile(line);
        await this.handle.datasync();
      } catch (error) {
        this.failed = true;
        throw error;
      }
      this.size += bytes;
      this.list.push(entry);
      return entry;
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  async close(): Promise<void> {
    await this.tail.catch(() => undefined);
    await this.handle.close();
  }
}
