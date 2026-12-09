import { randomBytes } from 'node:crypto';
import type { ChallengeRecord, PublicState } from './state.js';

/**
 * Rolling windows for "at most N sponsored transactions per account, per client address and in all, in the last 24 hours".
 * Kept in the public state, so a restart does not give anyone a fresh allowance. A slot is taken before the sponsor signs and is
 * given back only when nothing was signed.
 */
export class RollingWindows {
  constructor(
    private readonly state: PublicState,
    private readonly now: () => number = Date.now,
  ) {}

  private live(key: string, windowMs: number): number[] {
    const kept = (this.state.data.windows[key] ?? []).filter((t) => this.now() - t < windowMs);
    if (kept.length === 0) delete this.state.data.windows[key];
    else this.state.data.windows[key] = kept;
    return kept;
  }

  /** Whether one more would fit, without taking it. */
  has(key: string, max: number, windowMs: number): boolean {
    return this.live(key, windowMs).length < max;
  }

  /** Takes a slot when there is one. The seconds until the oldest slot leaves the window when there is none. */
  take(key: string, max: number, windowMs: number): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const kept = this.live(key, windowMs);
    if (kept.length >= max) {
      const oldest = Math.min(...kept);
      return {
        ok: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - this.now()) / 1000)),
      };
    }
    kept.push(this.now());
    this.state.data.windows[key] = kept;
    this.state.changed();
    return { ok: true };
  }

  giveBack(key: string, windowMs: number): void {
    const kept = this.live(key, windowMs);
    kept.pop();
    if (kept.length === 0) delete this.state.data.windows[key];
    this.state.changed();
  }

  /** Forgets keys whose events have all left the window (called now and then, so the file stays small). */
  prune(windowMs: number): void {
    for (const key of Object.keys(this.state.data.windows)) this.live(key, windowMs);
    this.state.changed();
  }
}

export type ChallengeOutcome =
  | { ok: true; record: ChallengeRecord }
  | { ok: false; reason: 'challenge_unknown' | 'challenge_expired' | 'challenge_used' };

/**
 * Challenges for the account proof. A challenge is a random id and a random nonce, issued for one account and one transaction
 * digest, valid for a short time, and usable once: the first time it is presented it is marked used, whatever happens next.
 * The id is 128 bits from the system's random source, so one cannot be guessed. The store is bounded: past `maxOpen` unused
 * challenges, or `maxPerAccount` for one account, it issues no more until some expire.
 */
export class ChallengeStore {
  constructor(
    private readonly state: PublicState,
    private readonly options: {
      ttlSeconds: number;
      maxOpen: number;
      maxPerAccount: number;
      now?: () => number;
    },
  ) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** Drops what expired more than ten minutes ago. */
  prune(): void {
    const cutoff = this.now() - 600_000;
    for (const [id, record] of Object.entries(this.state.data.challenges))
      if (record.expiresAt < cutoff) delete this.state.data.challenges[id];
    this.state.changed();
  }

  private open(account?: string): number {
    const now = this.now();
    return Object.values(this.state.data.challenges).filter(
      (c) => !c.used && c.expiresAt > now && (account === undefined || c.account === account),
    ).length;
  }

  issue(input: {
    account: string;
    digest: string;
    client: string;
  }):
    | { ok: true; id: string; nonce: string; issuedAt: number; expiresAt: number }
    | { ok: false; reason: 'challenges_busy' } {
    this.prune();
    if (this.open() >= this.options.maxOpen || this.open(input.account) >= this.options.maxPerAccount)
      return { ok: false, reason: 'challenges_busy' };
    const id = randomBytes(16).toString('hex');
    const nonce = randomBytes(16).toString('hex');
    const issuedAt = this.now();
    const expiresAt = issuedAt + this.options.ttlSeconds * 1000;
    this.state.data.challenges[id] = {
      account: input.account,
      digest: input.digest,
      nonce,
      issuedAt,
      expiresAt,
      used: false,
      client: input.client,
    };
    this.state.changed();
    return { ok: true, id, nonce, issuedAt, expiresAt };
  }

  /** Presents a challenge. It is used up by this call whether or not what follows succeeds. */
  consume(id: string): ChallengeOutcome {
    const record = Object.hasOwn(this.state.data.challenges, id) ? this.state.data.challenges[id] : undefined;
    if (record === undefined) return { ok: false, reason: 'challenge_unknown' };
    if (record.used) return { ok: false, reason: 'challenge_used' };
    record.used = true;
    this.state.changed();
    if (this.now() > record.expiresAt) return { ok: false, reason: 'challenge_expired' };
    return { ok: true, record };
  }
}
