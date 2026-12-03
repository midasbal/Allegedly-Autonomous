import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

/** What a payer was first seen to be: the Concordium owner and the agent token of its first accepted receipt. */
export interface PinRecord {
  owner: string;
  /** The agent token of the latest accepted receipt. It is enforced only when the gate pins tokens. */
  token: string;
  firstReceiptId: string;
  firstSeenUnix: number;
  updatedUnix: number;
}

/** Where trust-on-first-use pins are kept. Keys are lowercase EVM addresses. */
export interface PinBook {
  get(payer: string): PinRecord | undefined;
  /**
   * The signer most recently pinned to an agent token, with its record, or undefined. Pins stay keyed by signer; this
   * is the index by token that lets a new signer continue the relationship of an earlier one on the same agent.
   */
  byToken(token: string): { signer: string; record: PinRecord } | undefined;
  /** Saves a record durably before it returns. It rejects if the record could not be saved. */
  put(payer: string, record: PinRecord): Promise<void>;
}

const MAX_PINS = 10_000;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const CCD_ACCOUNT = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
/**
 * What a pin is keyed by: an EVM signer address in lowercase, or, for a native Concordium payment, the sender account as it is
 * (a base58 address is case sensitive, so it is never lowercased). The two cannot collide: base58 has no "0".
 */
const pinKey = (payer: string): string => (payer.startsWith('0x') ? payer.toLowerCase() : payer);
const isPinKey = (key: string): boolean => ADDRESS.test(key) || CCD_ACCOUNT.test(key);
const TOKEN = /^[0-9a-f]{16}$/;
const HEX64 = /^[0-9a-f]{64}$/;

function readRecord(value: unknown): PinRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (
    typeof r['owner'] !== 'string' ||
    !CCD_ACCOUNT.test(r['owner']) ||
    typeof r['token'] !== 'string' ||
    !TOKEN.test(r['token']) ||
    typeof r['firstReceiptId'] !== 'string' ||
    !HEX64.test(r['firstReceiptId']) ||
    !Number.isSafeInteger(r['firstSeenUnix']) ||
    !Number.isSafeInteger(r['updatedUnix'])
  )
    return null;
  return {
    owner: r['owner'],
    token: r['token'],
    firstReceiptId: r['firstReceiptId'],
    firstSeenUnix: r['firstSeenUnix'] as number,
    updatedUnix: r['updatedUnix'] as number,
  };
}

/** A pin book in one JSON file, rewritten atomically (write a temporary file, then rename it over the old one). */
export class FilePinBook implements PinBook {
  private queue: Promise<unknown> = Promise.resolve();
  /** The index by agent token: which signers hold a pin whose latest token is that one. Rebuilt on open, kept on save. */
  private readonly tokens = new Map<string, Set<string>>();

  private constructor(
    private readonly path: string,
    private readonly pins: Map<string, PinRecord>,
  ) {
    for (const [signer, record] of pins) this.index(signer, record);
  }

  private index(signer: string, record: PinRecord): void {
    const set = this.tokens.get(record.token) ?? new Set<string>();
    set.add(signer);
    this.tokens.set(record.token, set);
  }

  /** Opens the file, creating it on the first save. A file that exists but cannot be read or parsed is an error. */
  static async open(path: string): Promise<FilePinBook> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const pins = new Map<string, PinRecord>();
    let text: string | null = null;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('the pin file cannot be read');
    }
    if (text !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('the pin file is not valid JSON');
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        throw new Error('the pin file has an unexpected shape');
      for (const [payer, value] of Object.entries(parsed)) {
        const record = readRecord(value);
        if (!isPinKey(payer) || record === null) throw new Error('the pin file holds an invalid entry');
        pins.set(payer, record);
      }
    }
    return new FilePinBook(path, pins);
  }

  get(payer: string): PinRecord | undefined {
    return this.pins.get(pinKey(payer));
  }

  /**
   * The signer with the latest update among those pinned to a token. Ties go to the signer whose address sorts first. Only EVM
   * signers count: continuity is for a new KEY of the same agent, and a native account is not a key to continue from (and a
   * continued pin names its previous signer as an EVM address).
   */
  byToken(token: string): { signer: string; record: PinRecord } | undefined {
    const signers = this.tokens.get(token);
    if (signers === undefined) return undefined;
    let best: { signer: string; record: PinRecord } | undefined;
    for (const signer of signers) {
      if (!ADDRESS.test(signer)) continue;
      const record = this.pins.get(signer);
      if (record === undefined || record.token !== token) continue;
      if (
        best === undefined ||
        record.updatedUnix > best.record.updatedUnix ||
        (record.updatedUnix === best.record.updatedUnix && signer < best.signer)
      )
        best = { signer, record };
    }
    return best;
  }

  /** Saves one pin. Saves run one at a time, so each file written holds every pin saved before it. */
  put(payer: string, record: PinRecord): Promise<void> {
    const key = pinKey(payer);
    if (!isPinKey(key))
      return Promise.reject(new Error('a pin is keyed by an EVM address or a Concordium account'));
    const run = this.queue.then(
      () => this.save(key, record),
      () => this.save(key, record),
    );
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async save(key: string, record: PinRecord): Promise<void> {
    if (!this.pins.has(key) && this.pins.size >= MAX_PINS) throw new Error('the pin book is full');
    const next = new Map(this.pins).set(key, record);
    const temporary = `${this.path}.${process.pid}.tmp`;
    const handle = await open(temporary, 'w', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(Object.fromEntries(next), null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, this.path);
    this.pins.set(key, record);
    this.index(key, record);
  }
}
