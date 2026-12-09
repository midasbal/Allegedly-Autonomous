import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { mkdir } from 'node:fs/promises';

// All the public service's own state lives in one JSON file under the data directory (a Railway volume): the challenges, the
// rolling windows of the limits, the daily budgets and the sponsor's pending reservations. It is written atomically (a
// temporary file in the same directory, then a rename), so a restart sees either the old file or the new one and never half of
// one, and it holds no secret: addresses, hashes, counts and amounts. A file that does not parse stops the start rather than
// being replaced, because replacing it would reset the budgets.

export interface ChallengeRecord {
  account: string;
  /** SHA-256 of the canonical transaction the challenge is for, lowercase hex. */
  digest: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  used: boolean;
  client: string;
}

export interface ReservationRecord {
  budget: 'ccd' | 'gas';
  /** The worst case reserved, as a decimal string of the budget's unit (microCCD, wei). */
  amount: string;
  createdAt: number;
  /** For a sponsor reservation: what is needed to find out whether the transaction was ever used. */
  account?: string;
  nonce?: string;
  expiry?: number;
}

export interface BudgetDay {
  day: string;
  spent: string;
  count: number;
}

export interface PublicStateData {
  v: 1;
  challenges: Record<string, ChallengeRecord>;
  /** Timestamps in milliseconds of sponsored transactions, by key ("account:...", "client:...", "global"). */
  windows: Record<string, number[]>;
  budgets: Record<string, BudgetDay>;
  reservations: Record<string, ReservationRecord>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function emptyState(): PublicStateData {
  return { v: 1, challenges: {}, windows: {}, budgets: {}, reservations: {} };
}

function parseState(value: unknown): PublicStateData {
  if (
    !isRecord(value) ||
    value['v'] !== 1 ||
    !isRecord(value['challenges']) ||
    !isRecord(value['windows']) ||
    !isRecord(value['budgets']) ||
    !isRecord(value['reservations'])
  )
    throw new Error('the public state file is not in the expected shape');
  return value as unknown as PublicStateData;
}

export class PublicState {
  private writing: Promise<void> = Promise.resolve();
  private dirty = false;

  private constructor(
    private readonly path: string,
    readonly data: PublicStateData,
  ) {}

  /** Opens (or creates) the state file inside `dir`. Throws, without touching it, if it exists and cannot be read. */
  static async open(dir: string): Promise<PublicState> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, 'public-state.json');
    let text: string | undefined;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('the public state file cannot be read');
    }
    if (text === undefined) return new PublicState(path, emptyState());
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(
        'the public state file does not parse; it is left as it is, and the service does not start',
      );
    }
    return new PublicState(path, parseState(parsed));
  }

  /** Marks the state changed and writes it soon. Writes are serialized and each is atomic. */
  changed(): void {
    this.dirty = true;
    this.writing = this.writing.then(() => this.write()).catch(() => undefined);
  }

  /** Waits until everything changed so far is on disk. */
  async flush(): Promise<void> {
    this.changed();
    await this.writing;
  }

  private async write(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    const temporary = `${this.path}.tmp`;
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify(this.data), { mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, this.path);
  }
}
