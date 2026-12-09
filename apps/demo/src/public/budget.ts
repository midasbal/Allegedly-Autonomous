import { randomBytes } from 'node:crypto';
import type { PublicState } from './state.js';

// A budget per UTC day, kept in the public state so it survives a restart: a service that forgot what it had spent when it was
// restarted would give an attacker who can make it crash a fresh budget. The same worst-case reservation as the run budget
// (apps/demo/src/sponsor-budget.ts): the worst case of a spend is reserved before it can happen, so spends in flight can never
// carry the day past its limit, and the real amount replaces the reservation when it is known.

export interface BudgetReservation {
  readonly id: string;
  /** Records what it really cost. With null (not known) the reserved worst case is kept as spent. */
  commit(actual: bigint | null): void;
  /** Gives the reservation back: nothing was spent. */
  release(): void;
}

/** What the facilitator service needs from a budget (the run budget and this daily one both fit). */
export interface BudgetLike {
  available(worstCase?: bigint): boolean;
  reserve(worstCase?: bigint): { commit(actual: bigint | null): void; release(): void } | null;
  snapshot(): object;
}

export interface DailyBudgetOptions {
  key: 'ccd' | 'gas';
  /** The most that may be spent in one UTC day, in the budget's unit (microCCD, wei). */
  maxPerDay: bigint;
  /** The most spends in one UTC day. */
  maxCountPerDay: number;
  /** The worst case reserved when the caller names none. */
  defaultWorstCase: bigint;
  now?: () => number;
}

export const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export class DailyBudget implements BudgetLike {
  private readonly now: () => number;

  constructor(
    private readonly state: PublicState,
    private readonly options: DailyBudgetOptions,
  ) {
    this.now = options.now ?? Date.now;
    if (options.maxPerDay < 0n || options.defaultWorstCase <= 0n || options.maxCountPerDay < 0)
      throw new Error('a daily budget needs a non-negative limit, a positive worst case and a count');
  }

  private today() {
    const day = dayOf(this.now());
    const kept = this.state.data.budgets[this.options.key];
    if (kept === undefined || kept.day !== day) {
      const fresh = { day, spent: '0', count: 0 };
      this.state.data.budgets[this.options.key] = fresh;
      this.state.changed();
      return fresh;
    }
    return kept;
  }

  /** The reservations of this budget that are still open. */
  pending(): {
    id: string;
    amount: bigint;
    createdAt: number;
    account?: string;
    nonce?: string;
    expiry?: number;
  }[] {
    return Object.entries(this.state.data.reservations)
      .filter(([, r]) => r.budget === this.options.key)
      .map(([id, r]) => ({
        id,
        amount: BigInt(r.amount),
        createdAt: r.createdAt,
        ...(r.account !== undefined ? { account: r.account } : {}),
        ...(r.nonce !== undefined ? { nonce: r.nonce } : {}),
        ...(r.expiry !== undefined ? { expiry: r.expiry } : {}),
      }));
  }

  private reserved(): bigint {
    return this.pending().reduce((sum, r) => sum + r.amount, 0n);
  }

  available(worstCase: bigint = this.options.defaultWorstCase): boolean {
    const today = this.today();
    return (
      worstCase > 0n &&
      today.count + this.pending().length < this.options.maxCountPerDay &&
      BigInt(today.spent) + this.reserved() + worstCase <= this.options.maxPerDay
    );
  }

  reserve(
    worstCase: bigint = this.options.defaultWorstCase,
    detail: { account?: string; nonce?: string; expiry?: number } = {},
  ): BudgetReservation | null {
    if (!this.available(worstCase)) return null;
    const id = randomBytes(12).toString('hex');
    this.state.data.reservations[id] = {
      budget: this.options.key,
      amount: worstCase.toString(),
      createdAt: this.now(),
      ...detail,
    };
    this.state.changed();
    return this.handle(id);
  }

  /** A handle on an open reservation (also used to settle one found after a restart). */
  handle(id: string): BudgetReservation {
    return {
      id,
      commit: (actual) => this.finish(id, actual ?? 'worst'),
      release: () => this.finish(id, 'release'),
    };
  }

  private finish(id: string, how: bigint | 'worst' | 'release'): void {
    const record = this.state.data.reservations[id];
    if (record === undefined) return;
    delete this.state.data.reservations[id];
    if (how !== 'release') {
      const today = this.today();
      today.spent = (BigInt(today.spent) + (how === 'worst' ? BigInt(record.amount) : how)).toString();
      today.count += 1;
    }
    this.state.changed();
  }

  snapshot(): Record<string, string | number | boolean> {
    const today = this.today();
    const spent = BigInt(today.spent);
    const left = this.options.maxPerDay - spent - this.reserved();
    return {
      day: today.day,
      spent: today.spent,
      reserved: this.reserved().toString(),
      count: today.count,
      remaining: (left < 0n ? 0n : left).toString(),
      remainingCount: Math.max(0, this.options.maxCountPerDay - today.count - this.pending().length),
      exhausted: !this.available(),
    };
  }
}
