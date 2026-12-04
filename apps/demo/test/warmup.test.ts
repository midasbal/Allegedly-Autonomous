// The seller warms the chain reader before it reports ready, so the first paid request is not a cold read. These tests
// run the real seller and the real x402 middleware against the RECORDED /supported document (see support.ts). The
// warm-up function here is a plain function the test controls: what it must do (read both registries) is tested in
// packages/core/test/warmup.test.ts, and measured against the live testnet by `scripts/latency.ts warmup`.
import { afterEach, describe, expect, it } from 'vitest';
import type { AccountabilityGate } from '@allegedly-autonomous/gate';
import { loadRecordedCase } from '../../../packages/core/test/support/fixtures.js';
import { harness, type Harness } from '../../../packages/gate/test/support.js';
import { createSeller } from '../src/seller.js';
import { startFacilitator, untilReady } from './support.js';

const recorded = loadRecordedCase('key-revoked');
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function sellerWith(
  facilitatorUrl: string,
  warmup: (() => Promise<unknown>) | undefined,
  extra: { warmupTimeoutMs?: number } = {},
) {
  const gateHarness: Harness = await harness(recorded);
  const logs: string[] = [];
  const stop = new AbortController();
  const app = createSeller({
    gate: gateHarness.gate as unknown as AccountabilityGate,
    store: gateHarness.store,
    payTo: recorded.requirements.payTo,
    facilitatorUrl,
    corsOrigins: [],
    trustProxyHops: 0,
    log: (level, msg, fields) => void logs.push(JSON.stringify({ level, msg, ...fields })),
    paidRoutes: { 'GET /api/ping': { price: '$0.01', description: 'test route' } },
    facilitatorBackoff: { initialMs: 20, maxMs: 80, minRetryGapMs: 10 },
    stopSignal: stop.signal,
    ...(warmup ? { warmup } : {}),
    ...extra,
  });
  cleanups.push(async () => {
    stop.abort();
    await gateHarness.cleanup();
  });
  const health = async () => (await (await app.request('/health')).json()) as Record<string, unknown>;
  return { app, logs, health };
}

describe('seller warm-up', () => {
  it('is not ready until the warm-up has finished, even though the facilitator is up', async () => {
    const facilitator = await startFacilitator();
    cleanups.push(() => facilitator.close());
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => void (finish = resolve));
    const { app, health } = await sellerWith(facilitator.url, () => gate);

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await health()).toMatchObject({ facilitatorReady: false, warmup: 'running' });
    expect((await app.request('/api/ping')).status).toBe(503);

    finish();
    await untilReady(app);
    expect(await health()).toMatchObject({ facilitatorReady: true, warmup: 'done' });
    expect((await app.request('/api/ping')).status).toBe(402);
  });

  it('runs once, at the start, and is logged with its duration', async () => {
    const facilitator = await startFacilitator({ failFirst: 3 });
    cleanups.push(() => facilitator.close());
    let calls = 0;
    const { app, logs } = await sellerWith(facilitator.url, async () => void (calls += 1));
    await untilReady(app);
    expect(calls).toBe(1);
    expect(logs.filter((l) => l.includes('"msg":"warmup"'))).toHaveLength(1);
    expect(logs.join('\n')).toMatch(/"msg":"warmup".*"ms":\d+/);
  });

  it('a warm-up that fails is logged without a stack trace and does not keep the seller from becoming ready', async () => {
    const facilitator = await startFacilitator();
    cleanups.push(() => facilitator.close());
    const { app, health, logs } = await sellerWith(facilitator.url, () =>
      Promise.reject(new Error('the node at https://secret.example could not be reached')),
    );
    await untilReady(app);
    expect(await health()).toMatchObject({ facilitatorReady: true, warmup: 'failed' });
    const text = logs.join('\n');
    expect(text).toContain('"failed":true');
    expect(text).not.toContain('secret.example');
    expect(text).not.toContain('    at ');
    expect((await app.request('/api/ping')).status).toBe(402);
  });

  it('a warm-up that never finishes is cut off at the timeout', async () => {
    const facilitator = await startFacilitator();
    cleanups.push(() => facilitator.close());
    const started = Date.now();
    const { app, health, logs } = await sellerWith(
      facilitator.url,
      () => new Promise<never>(() => undefined),
      {
        warmupTimeoutMs: 120,
      },
    );
    await untilReady(app);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(await health()).toMatchObject({ warmup: 'failed' });
    expect(logs.join('\n')).toContain('"reason":"timeout"');
  });

  it('without a warm-up function the seller behaves as before', async () => {
    const facilitator = await startFacilitator();
    cleanups.push(() => facilitator.close());
    const { app, health } = await sellerWith(facilitator.url, undefined);
    await untilReady(app);
    expect(await health()).toMatchObject({ warmup: 'skipped' });
  });
});
