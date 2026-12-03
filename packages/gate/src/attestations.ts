import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { presentationSha256 } from '@allegedly-autonomous/core';

// Uploaded owner attestations, kept by the SHA-256 of their canonical bytes and by nothing else. A payment names a presentation
// by that hash (the presentation itself would make the PAYMENT-SIGNATURE header 12.9 KB), and the gate looks it up here.
//
// The store keeps a value only under the hash of its own canonical bytes, so a name can never lead to different bytes than the
// ones that were hashed, whoever uploaded them. It is a cache of what agents uploaded, not evidence: the receipt that used a
// presentation carries its own copy.

export interface AttestationStore {
  /** Keeps a presentation under its hash and returns the hash. */
  put(presentation: unknown): Promise<string>;
  /** The presentation stored under this hash, or null. It does not throw for a missing or unreadable entry. */
  get(sha256: string): Promise<unknown | null>;
}

const HASH = /^[0-9a-f]{64}$/;
const DEFAULT_MAX_ENTRIES = 2_000;

/** In memory, for tests. */
export class MemoryAttestationStore implements AttestationStore {
  private readonly items = new Map<string, unknown>();
  constructor(private readonly maxEntries = DEFAULT_MAX_ENTRIES) {}
  put(presentation: unknown): Promise<string> {
    const sha = presentationSha256(presentation);
    this.items.delete(sha);
    this.items.set(sha, presentation);
    while (this.items.size > this.maxEntries) this.items.delete(this.items.keys().next().value as string);
    return Promise.resolve(sha);
  }
  get(sha256: string): Promise<unknown | null> {
    return Promise.resolve(this.items.get(sha256) ?? null);
  }
  get size(): number {
    return this.items.size;
  }
}

/**
 * One file per presentation, named by its hash, in one directory. A write goes to a temporary name and is renamed into
 * place. When more than `maxEntries` are kept, the oldest are removed, so a flood of uploads cannot fill the disk.
 */
export class FileAttestationStore implements AttestationStore {
  private constructor(
    private readonly dir: string,
    private readonly maxEntries: number,
  ) {}

  static async open(dir: string, maxEntries = DEFAULT_MAX_ENTRIES): Promise<FileAttestationStore> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return new FileAttestationStore(dir, maxEntries);
  }

  async put(presentation: unknown): Promise<string> {
    const sha = presentationSha256(presentation);
    const final = join(this.dir, `${sha}.json`);
    const temp = join(this.dir, `${sha}.${process.pid}.${Date.now()}.tmp`);
    await writeFile(temp, JSON.stringify(presentation), { mode: 0o600 });
    await rename(temp, final);
    await this.trim();
    return sha;
  }

  async get(sha256: string): Promise<unknown | null> {
    if (!HASH.test(sha256)) return null;
    try {
      return JSON.parse(await readFile(join(this.dir, `${sha256}.json`), 'utf8')) as unknown;
    } catch {
      return null;
    }
  }

  private async trim(): Promise<void> {
    const names = (await readdir(this.dir)).filter((n) => n.endsWith('.json'));
    if (names.length <= this.maxEntries) return;
    const dated = await Promise.all(
      names.map(async (n) => ({ n, t: (await stat(join(this.dir, n))).mtimeMs })),
    );
    dated.sort((a, b) => a.t - b.t);
    for (const { n } of dated.slice(0, names.length - this.maxEntries))
      await rm(join(this.dir, n), { force: true });
  }
}
