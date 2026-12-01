import { describe, expect, it } from 'vitest';
import { CallPacer, ChainReadError, classifyChainError, isRateLimited } from '../src/chain/pacer.js';

/** A controllable clock: sleeping advances time, so the tests are exact and take no real time. */
function clock() {
  let now = 1_000;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    sleep: async (ms: number) => {
      slept.push(ms);
      await Promise.resolve(); // time moves after the call, so calls that arrive together see the same clock
      now += ms;
    },
    advance: (ms: number) => void (now += ms),
  };
}

describe('CallPacer', () => {
  it('spaces call starts by the minimum gap', async () => {
    const c = clock();
    const pacer = new CallPacer({ minGapMs: 100, now: c.now, sleep: c.sleep });
    // Three calls arrive at the same instant: they must start 0, 100 and 200 ms from now.
    await Promise.all([1, 2, 3].map((n) => pacer.run(`k${n}`, async () => n)));
    expect(c.slept).toEqual([100, 200]);
  });

  it('backs off exponentially on HTTP 429 and then succeeds', async () => {
    const c = clock();
    const pacer = new CallPacer({
      minGapMs: 0,
      backoffBaseMs: 500,
      maxBackoffMs: 8000,
      now: c.now,
      sleep: c.sleep,
    });
    let attempts = 0;
    const result = await pacer.run('k', async () => {
      attempts++;
      if (attempts < 4) throw new Error('Received HTTP status code 429');
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(attempts).toBe(4);
    expect(c.slept.filter((ms) => ms >= 500)).toEqual([500, 1000, 2000]);
  });

  it('caps the backoff and fails closed after the retries are used up', async () => {
    const c = clock();
    const pacer = new CallPacer({
      minGapMs: 0,
      maxRetries: 3,
      backoffBaseMs: 500,
      maxBackoffMs: 800,
      now: c.now,
      sleep: c.sleep,
    });
    const error = await pacer
      .run('k', async () => Promise.reject(new Error('429 Too Many Requests')))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChainReadError);
    expect((error as ChainReadError).kind).toBe('rate_limited');
    expect(c.slept.filter((ms) => ms >= 500)).toEqual([500, 800, 800]);
  });

  it('does not retry errors that are not rate limits', async () => {
    const c = clock();
    const pacer = new CallPacer({ minGapMs: 0, now: c.now, sleep: c.sleep });
    let attempts = 0;
    await expect(
      pacer.run('k', async () => {
        attempts++;
        throw new Error('invoke rejected');
      }),
    ).rejects.toThrow('invoke rejected');
    expect(attempts).toBe(1);
  });

  it('shares one in-flight call between concurrent identical reads', async () => {
    const c = clock();
    const pacer = new CallPacer({ minGapMs: 0, now: c.now, sleep: c.sleep });
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fn = async () => {
      calls++;
      await gate;
      return calls;
    };
    const a = pacer.run('same', fn);
    const b = pacer.run('same', fn);
    const other = pacer.run('different', async () => 'x');
    release();
    expect(await a).toBe(1);
    expect(await b).toBe(1);
    expect(await other).toBe('x');
    expect(calls).toBe(1);
  });

  it('caches nothing: a call made after the first settled runs again', async () => {
    const c = clock();
    const pacer = new CallPacer({ minGapMs: 0, now: c.now, sleep: c.sleep });
    let calls = 0;
    const fn = async () => ++calls;
    expect(await pacer.run('k', fn)).toBe(1);
    expect(await pacer.run('k', fn)).toBe(2);
  });
});

describe('error classification', () => {
  it.each([
    ['Received HTTP status code 429', 'rate_limited'],
    ['RESOURCE_EXHAUSTED: slow down', 'rate_limited'],
    ['connect ECONNREFUSED 127.0.0.1:1', 'network'],
    ['TypeError: fetch failed', 'network'],
    ['block not found', 'block_unavailable'],
    ['something else entirely', 'invoke_failed'],
  ])('%s is %s', (message, kind) => {
    expect(classifyChainError(new Error(message))).toBe(kind);
  });

  it('keeps the kind of a ChainReadError', () => {
    expect(classifyChainError(new ChainReadError('schema_unavailable', 'x'))).toBe('schema_unavailable');
  });

  it('isRateLimited recognises the usual signals only', () => {
    expect(isRateLimited(new Error('HTTP 429'))).toBe(true);
    expect(isRateLimited(new Error('HTTP 500'))).toBe(false);
  });
});
