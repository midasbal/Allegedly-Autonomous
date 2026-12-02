export interface BucketOptions {
  /** The most tokens a key can hold, and the size of a burst. */
  capacity: number;
  /** Tokens added per second. */
  refillPerSecond: number;
  /** The most keys tracked at once. The least recently used key is forgotten first. */
  maxKeys: number;
}

export type Take = { ok: true } | { ok: false; retryAfterSeconds: number };

function assertBucketOptions(options: BucketOptions): void {
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  if (!positive(options.capacity) || !positive(options.refillPerSecond) || !positive(options.maxKeys)) {
    throw new Error('bucket options must be positive finite numbers');
  }
}

/** One token bucket per key, with a bounded number of keys. The clock is injected so tests can control time. */
export class KeyedTokenBuckets {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly options: BucketOptions,
    private readonly now: () => number,
  ) {
    assertBucketOptions(options);
  }

  take(key: string, cost = 1): Take {
    const t = this.now();
    const existing = this.buckets.get(key);
    const tokens = existing
      ? Math.min(
          this.options.capacity,
          existing.tokens + ((t - existing.at) / 1000) * this.options.refillPerSecond,
        )
      : this.options.capacity;
    this.buckets.delete(key);
    if (tokens >= cost) {
      this.buckets.set(key, { tokens: tokens - cost, at: t });
      this.evict();
      return { ok: true };
    }
    this.buckets.set(key, { tokens, at: t });
    this.evict();
    return {
      ok: false,
      retryAfterSeconds: Math.max(1, Math.ceil((cost - tokens) / this.options.refillPerSecond)),
    };
  }

  get size(): number {
    return this.buckets.size;
  }

  private evict(): void {
    while (this.buckets.size > this.options.maxKeys) {
      const oldest = this.buckets.keys().next();
      if (oldest.done) return;
      this.buckets.delete(oldest.value);
    }
  }
}

/** A cap on how many things run at once. It never queues: a caller over the cap is turned away at once. */
export class ConcurrencyLimiter {
  private active = 0;

  constructor(private readonly max: number) {
    if (!Number.isInteger(max) || max < 1) throw new Error('the concurrency cap must be a positive integer');
  }

  /** Returns a release function, or null when the cap is reached. Calling release twice is harmless. */
  tryAcquire(): (() => void) | null {
    if (this.active >= this.max) return null;
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
    };
  }

  get inFlight(): number {
    return this.active;
  }
}
