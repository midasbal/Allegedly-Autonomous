import type { ChainReadFailureDetail } from '../types.js';

export class ChainReadError extends Error {
  readonly kind: ChainReadFailureDetail;
  constructor(kind: ChainReadFailureDetail, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ChainReadError';
    this.kind = kind;
  }
}

export interface PacerOptions {
  /** Minimum gap between the starts of two node calls. */
  minGapMs: number;
  /** How many times a rate-limited call is retried before the read fails closed. */
  maxRetries: number;
  /** First backoff delay. Each further retry doubles it, up to maxBackoffMs. */
  backoffBaseMs: number;
  maxBackoffMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export const DEFAULT_PACER_OPTIONS: PacerOptions = {
  minGapMs: 100,
  maxRetries: 5,
  backoffBaseMs: 500,
  maxBackoffMs: 8000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

const RATE_LIMITED = /429|RESOURCE_EXHAUSTED|too many requests|rate limit/i;
const NETWORK =
  /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|network|UNAVAILABLE|socket|timeout|timed out/i;
const NOT_FOUND = /not found|NOT_FOUND|does not exist|unknown block/i;

function messageOf(error: unknown): string {
  if (error instanceof Error)
    return `${error.name} ${error.message} ${String((error as { code?: unknown }).code ?? '')}`;
  return String(error);
}

export function isRateLimited(error: unknown): boolean {
  return RATE_LIMITED.test(messageOf(error));
}

/** Maps a thrown error to the failure detail recorded in a chain_read_failed verdict. */
export function classifyChainError(error: unknown): ChainReadFailureDetail {
  if (error instanceof ChainReadError) return error.kind;
  const text = messageOf(error);
  if (RATE_LIMITED.test(text)) return 'rate_limited';
  if (NOT_FOUND.test(text)) return 'block_unavailable';
  if (NETWORK.test(text)) return 'network';
  return 'invoke_failed';
}

/**
 * Paces calls to a node: it spaces call starts by a minimum gap, retries rate-limited calls with
 * exponential backoff, and shares one in-flight promise between concurrent identical calls. It never
 * stores a result once the call has settled, so it caches nothing.
 */
export class CallPacer {
  private nextStart = 0;
  private readonly inflight = new Map<string, Promise<unknown>>();
  readonly options: PacerOptions;

  constructor(options: Partial<PacerOptions> = {}) {
    this.options = { ...DEFAULT_PACER_OPTIONS, ...options };
  }

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<T>;
    const promise = this.execute(fn).finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }

  private async waitForSlot(): Promise<void> {
    const { now, sleep, minGapMs } = this.options;
    const start = Math.max(now(), this.nextStart);
    this.nextStart = start + minGapMs;
    const wait = start - now();
    if (wait > 0) await sleep(wait);
  }

  private async execute<T>(fn: () => Promise<T>): Promise<T> {
    const { maxRetries, backoffBaseMs, maxBackoffMs, sleep } = this.options;
    for (let attempt = 0; ; attempt++) {
      await this.waitForSlot();
      try {
        return await fn();
      } catch (error) {
        if (!isRateLimited(error)) throw error;
        if (attempt >= maxRetries) {
          throw new ChainReadError('rate_limited', `node rate limit persisted after ${maxRetries} retries`, {
            cause: error,
          });
        }
        await sleep(Math.min(backoffBaseMs * 2 ** attempt, maxBackoffMs));
      }
    }
  }
}
