import type { Logger } from './log.js';

export interface BackoffOptions {
  /** The wait before the second attempt. Default 500 ms. */
  initialMs?: number;
  /** The longest wait between attempts. Default 15 seconds. */
  maxMs?: number;
  /** The least time between two attempts started by incoming requests. Default 1 second. */
  minRetryGapMs?: number;
}

export interface Readiness {
  /** True once the facilitator's supported list has been read and the routes checked against it. */
  isReady(): boolean;
  /** Called when a request arrives while not ready: starts an attempt now if none is running and one is due. */
  nudge(): void;
  /** How many attempts have been made, and the kind of the last failure. For health output. */
  status(): { ready: boolean; attempts: number; lastFailure: string | null };
}

/**
 * Tracks whether the seller's facilitator is usable. It tries at once, and on failure keeps trying with a bounded
 * exponential backoff until it succeeds, so the seller does not depend on the facilitator being up first. It never
 * gives up and never throws: a failure is a log line and a longer wait. Retrying stops when `signal` aborts.
 */
export function trackReadiness(options: {
  initialize: () => Promise<void>;
  log: Logger;
  backoff?: BackoffOptions;
  signal?: AbortSignal;
}): Readiness {
  const initialMs = options.backoff?.initialMs ?? 500;
  const maxMs = options.backoff?.maxMs ?? 15_000;
  const minGap = options.backoff?.minRetryGapMs ?? 1000;
  let ready = false;
  let attempts = 0;
  let lastFailure: string | null = null;
  let running = false;
  let lastEndedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (): void => {
    if (ready || options.signal?.aborted) return;
    const wait = Math.min(maxMs, initialMs * 2 ** Math.min(attempts - 1, 20));
    timer = setTimeout(() => void attempt(), wait);
    timer.unref();
  };

  const attempt = async (): Promise<void> => {
    if (ready || running || options.signal?.aborted) return;
    if (timer !== undefined) clearTimeout(timer);
    running = true;
    attempts += 1;
    try {
      await options.initialize();
      ready = true;
      lastFailure = null;
      options.log('info', 'facilitator', { ready: true, attempts });
    } catch (error) {
      // Only the kind and a short message are kept: never a stack, never anything from a response body.
      lastFailure = `${error instanceof Error ? error.name : 'Error'}: ${error instanceof Error ? error.message.slice(0, 120) : ''}`;
      options.log('warn', 'facilitator', { ready: false, attempts, failure: lastFailure });
      schedule();
    } finally {
      running = false;
      lastEndedAt = Date.now();
    }
  };

  void attempt();

  return {
    isReady: () => ready,
    nudge: () => {
      if (!ready && !running && Date.now() - lastEndedAt >= minGap) void attempt();
    },
    status: () => ({ ready, attempts, lastFailure }),
  };
}
