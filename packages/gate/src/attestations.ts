import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { presentationSha256 } from '@allegedly-autonomous/core';

// Uploaded owner attestations, kept by the SHA-256 of their canonical bytes and by nothing else. A payment names a presentation
// by that hash (the presentation itself would make the PAYMENT-SIGNATURE header 12.9 KB), and the gate looks it up here.
//
// The store keeps a value only under the hash of its own canonical bytes, so a name can never lead to different bytes than the
// ones that were hashed, whoever uploaded them. What may be stored is decided before it reaches the store (the seller keeps an
// upload only if its hash is the one the agent's owner anchored on chain), and the store itself is bounded in entries and in
// bytes. When it is full it REFUSES new entries: it never drops one to make room, because every entry is one an owner anchored,
// and silently losing it would make that owner's payments fail without a trace.

export interface AttestationStore {
  /** Keeps a presentation under its hash and returns the hash. Throws AttestationStoreFull when there is no room. */
  put(presentation: unknown): Promise<string>;
  /** The presentation stored under this hash, or null. It does not throw for a missing or unreadable entry. */
  get(sha256: string): Promise<unknown | null>;
  /** How much is kept and how much may be. */
  stats(): AttestationStoreStats;
}

export interface AttestationStoreStats {
  entries: number;
  bytes: number;
  maxEntries: number;
  maxBytes: number;
  /** True when a new entry would be refused. */
  full: boolean;
}

export class AttestationStoreFull extends Error {
  constructor(readonly stats: AttestationStoreStats) {
    super(
      `the attestation store is full (${stats.entries} of ${stats.maxEntries} entries, ${stats.bytes} of ${stats.maxBytes} bytes)`,
    );
    this.name = 'AttestationStoreFull';
  }
}

export interface AttestationStoreLimits {
  /** Default 2000. */
  maxEntries?: number;
  /** Default 16 MiB. */
  maxBytes?: number;
}

const HASH = /^[0-9a-f]{64}$/;
const DEFAULT_MAX_ENTRIES = 2_000;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;

abstract class Bounded {
  protected abstract entries: number;
  protected abstract bytes: number;
  protected readonly maxEntries: number;
  protected readonly maxBytes: number;
  constructor(limits: AttestationStoreLimits) {
    this.maxEntries = limits.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxBytes = limits.maxBytes ?? DEFAULT_MAX_BYTES;
    if (
      !Number.isInteger(this.maxEntries) ||
      this.maxEntries < 1 ||
      !Number.isInteger(this.maxBytes) ||
      this.maxBytes < 1
    )
      throw new Error('the attestation store limits must be positive whole numbers');
  }
  stats(): AttestationStoreStats {
    return {
      entries: this.entries,
      bytes: this.bytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
      full: this.entries >= this.maxEntries || this.bytes >= this.maxBytes,
    };
  }
  /** Whether one more entry of `size` bytes fits. */
  protected fits(size: number): boolean {
    return this.entries + 1 <= this.maxEntries && this.bytes + size <= this.maxBytes;
  }
}

/** In memory, for tests. */
export class MemoryAttestationStore extends Bounded implements AttestationStore {
  private readonly items = new Map<string, { value: unknown; size: number }>();
  protected entries = 0;
  protected bytes = 0;
  constructor(limits: AttestationStoreLimits = {}) {
    super(limits);
  }
  put(presentation: unknown): Promise<string> {
    const sha = presentationSha256(presentation);
    // an entry that is already kept costs nothing again, even when the store is full
    if (this.items.has(sha)) return Promise.resolve(sha);
    const size = JSON.stringify(presentation).length;
    if (!this.fits(size)) return Promise.reject(new AttestationStoreFull(this.stats()));
    this.items.set(sha, { value: presentation, size });
    this.entries += 1;
    this.bytes += size;
    return Promise.resolve(sha);
  }
  get(sha256: string): Promise<unknown | null> {
    return Promise.resolve(this.items.get(sha256)?.value ?? null);
  }
  get size(): number {
    return this.items.size;
  }
}

/**
 * One file per presentation, named by its hash, in one directory. A write goes to a temporary name and is renamed into place.
 * The count and the size are read from the directory when it is opened and kept as writes happen, so a restart does not reset
 * them. Writes are serialized, so two uploads cannot both take the last slot.
 */
export class FileAttestationStore extends Bounded implements AttestationStore {
  protected entries = 0;
  protected bytes = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private constructor(
    private readonly dir: string,
    limits: AttestationStoreLimits,
  ) {
    super(limits);
  }

  static async open(dir: string, limits: AttestationStoreLimits = {}): Promise<FileAttestationStore> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const store = new FileAttestationStore(dir, limits);
    for (const name of (await readdir(dir)).filter((n) => /^[0-9a-f]{64}\.json$/.test(n))) {
      store.entries += 1;
      store.bytes += (await stat(join(dir, name))).size;
    }
    return store;
  }

  put(presentation: unknown): Promise<string> {
    const run = this.tail.then(() => this.write(presentation));
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async write(presentation: unknown): Promise<string> {
    const sha = presentationSha256(presentation);
    const final = join(this.dir, `${sha}.json`);
    const text = JSON.stringify(presentation);
    const size = Buffer.byteLength(text);
    const known = await stat(final).then(
      () => true,
      () => false,
    );
    if (known) return sha;
    if (!this.fits(size)) throw new AttestationStoreFull(this.stats());
    const temp = join(this.dir, `${sha}.${process.pid}.${Date.now()}.tmp`);
    await writeFile(temp, text, { mode: 0o600 });
    await rename(temp, final);
    this.entries += 1;
    this.bytes += size;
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
}
