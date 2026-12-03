/**
 * The sponsor exposure of the native Concordium rail. The facilitator's sponsor account pays the transaction fee of every
 * native payment it settles, in CCD, whatever the payment moves (CCD, or a protocol-level token like EUDemo). So the fee is a
 * cost the operator carries and a stranger who can get payments accepted can make it spend. This is the cap on that cost for
 * one run of the service: a total fee budget and a count of settlements, with a worst-case amount reserved before each
 * settlement is submitted, so that settlements in flight can never carry the spend past the budget.
 *
 * The worst case is not a guess made here: the caller derives it from the cap the gate puts on a transaction's energy and the
 * price of energy on chain (`worstCaseFeeMicroCcd` in the core package) and passes it to `reserve`.
 *
 * It is in memory on purpose: the budget is "for the run". A restart is a new run, with a new budget the operator chose.
 */
export interface SponsorBudgetOptions {
  /** The most the sponsor may spend on fees in this run, in microCCD. */
  maxTotalMicroCcd: bigint;
  /** The most settlements in this run. */
  maxSettlements: number;
  /**
   * The worst case of one settlement to reserve when the caller names none, in microCCD. The facilitator service always names
   * one (derived from the energy cap and the fee rate), so this is only the reference the snapshot's `exhausted` is judged by.
   */
  reservePerSettlementMicroCcd: bigint;
}

export interface Reservation {
  /** Records what the settlement really cost. With null (not known) the reserved worst case is kept as spent. */
  commit(actualMicroCcd: bigint | null): void;
  /** Gives the reservation back: nothing was submitted. */
  release(): void;
}

export interface SponsorBudgetSnapshot {
  spentMicroCcd: string;
  reservedMicroCcd: string;
  settlements: number;
  remainingMicroCcd: string;
  remainingSettlements: number;
  exhausted: boolean;
}

export class SponsorBudget {
  private spent = 0n;
  private reserved = 0n;
  private count = 0;

  constructor(private readonly options: SponsorBudgetOptions) {
    if (options.maxTotalMicroCcd < 0n || options.reservePerSettlementMicroCcd <= 0n)
      throw new Error('the sponsor budget needs a non-negative total and a positive reservation');
    if (!Number.isSafeInteger(options.maxSettlements) || options.maxSettlements < 0)
      throw new Error('the sponsor budget needs a non-negative settlement count');
  }

  /** Whether one more settlement with this worst case could be reserved right now. */
  available(worstCaseMicroCcd: bigint = this.options.reservePerSettlementMicroCcd): boolean {
    return (
      worstCaseMicroCcd > 0n &&
      this.count < this.options.maxSettlements &&
      this.spent + this.reserved + worstCaseMicroCcd <= this.options.maxTotalMicroCcd
    );
  }

  /** Reserves the worst case of one settlement, or null when the budget does not allow another. */
  reserve(worstCaseMicroCcd: bigint = this.options.reservePerSettlementMicroCcd): Reservation | null {
    if (!this.available(worstCaseMicroCcd)) return null;
    const amount = worstCaseMicroCcd;
    this.reserved += amount;
    this.count += 1;
    let done = false;
    return {
      commit: (actual) => {
        if (done) return;
        done = true;
        this.reserved -= amount;
        this.spent += actual ?? amount;
      },
      release: () => {
        if (done) return;
        done = true;
        this.reserved -= amount;
        this.count -= 1;
      },
    };
  }

  snapshot(): SponsorBudgetSnapshot {
    const remaining = this.options.maxTotalMicroCcd - this.spent - this.reserved;
    return {
      spentMicroCcd: this.spent.toString(),
      reservedMicroCcd: this.reserved.toString(),
      settlements: this.count,
      remainingMicroCcd: (remaining < 0n ? 0n : remaining).toString(),
      remainingSettlements: Math.max(0, this.options.maxSettlements - this.count),
      exhausted: !this.available(),
    };
  }
}
