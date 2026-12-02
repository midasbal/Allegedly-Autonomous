// The seller must not depend on its facilitator starting first. These tests run the real seller and the real x402
// middleware against a facilitator that is down, late, or slow to recover. The facilitator here serves the RECORDED
// /supported document from x402.org and counts requests (see support.ts).
import { afterEach, describe, expect, it } from 'vitest';
import { RECEIPT_HEADER } from '@allegedly-autonomous/gate';
import { loadRecordedCase } from '../../../packages/core/test/support/fixtures.js';
import { harness, type Harness } from '../../../packages/gate/test/support.js';
import type { AccountabilityGate } from '@allegedly-autonomous/gate';
import { createSeller } from '../src/seller.js';
import { freePort, startFacilitator, untilReady } from './support.js';

const recorded = loadRecordedCase('key-revoked');
const fast = { initialMs: 20, maxMs: 80, minRetryGapMs: 10 };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function sellerAt(facilitatorUrl: string) {
  const gateHarness: Harness = await harness(recorded);
  const stop = new AbortController();
  const logs: string[] = [];
  const app = createSeller({
    gate: gateHarness.gate as unknown as AccountabilityGate,
    store: gateHarness.store,
    payTo: recorded.requirements.payTo,
    facilitatorUrl,
    corsOrigins: [],
    trustProxyHops: 0,
    log: (level, msg, fields) => void logs.push(JSON.stringify({ level, msg, ...fields })),
    paidRoutes: { 'GET /api/ping': { price: '$0.01', description: 'test route' } },
    facilitatorBackoff: fast,
    stopSignal: stop.signal,
  });
  cleanups.push(async () => {
    stop.abort();
    await gateHarness.cleanup();
  });
  return { app, logs, gateHarness };
}

describe('the facilitator is down', () => {
  it('paid routes answer 503 with a clear code, free routes keep working, and nothing leaks', async () => {
    const port = await freePort(); // nothing listens here
    const { app, logs } = await sellerAt(`http://127.0.0.1:${port}`);
    for (let i = 0; i < 3; i++) {
      const response = await app.request('/api/ping');
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('5');
      expect(await response.json()).toEqual({ error: 'facilitator_unavailable' });
      expect(response.headers.get(RECEIPT_HEADER)).toBeNull();
    }
    // a payment is turned away the same way, and the gate is never asked
    const paying = await app.request('/api/ping', { headers: { 'PAYMENT-SIGNATURE': 'x'.repeat(40) } });
    expect(paying.status).toBe(503);
    expect(paying.headers.get(RECEIPT_HEADER)).toBeNull();

    expect((await app.request('/health')).status).toBe(200);
    expect(await (await app.request('/health')).json()).toEqual({
      ok: true,
      facilitatorReady: false,
      warmup: 'skipped',
    });
    expect((await app.request('/receipts')).status).toBe(200);

    await new Promise((resolve) => setTimeout(resolve, 200)); // the failed attempts are logged as they end
    const text = logs.join('\n');
    expect(text).toContain('"msg":"facilitator"');
    expect(text).toContain('"ready":false');
    expect(text).not.toContain('    at ');
  });

  it('keeps retrying with a bounded wait between attempts, never faster than the backoff, never slower than its cap', async () => {
    const port = await freePort();
    const { logs } = await sellerAt(`http://127.0.0.1:${port}`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const attempts = logs.filter((l) => l.includes('"msg":"facilitator"')).length;
    // 20, 40, 80, 80, 80 ... ms between attempts: several tries in 0.7 s, but not a flood
    expect(attempts).toBeGreaterThanOrEqual(5);
    expect(attempts).toBeLessThanOrEqual(30);
  });
});

describe('the facilitator is late', () => {
  it('the seller starts first, becomes ready by itself once the facilitator is up, and then serves the challenge', async () => {
    const port = await freePort();
    const { app } = await sellerAt(`http://127.0.0.1:${port}`);
    expect((await app.request('/api/ping')).status).toBe(503);

    const facilitator = await startFacilitator({ port });
    cleanups.push(() => facilitator.close());
    await untilReady(app);

    const challenge = await app.request('/api/ping');
    expect(challenge.status).toBe(402);
    expect(challenge.headers.get('payment-required')).not.toBeNull();
    expect(await (await app.request('/health')).json()).toEqual({
      ok: true,
      facilitatorReady: true,
      warmup: 'skipped',
    });
    expect(facilitator.unexpected).toEqual([]);
  });

  it('a request that arrives while it is not ready starts an attempt without waiting for the timer', async () => {
    const port = await freePort();
    const { app } = await sellerAt(`http://127.0.0.1:${port}`);
    const facilitator = await startFacilitator({ port });
    cleanups.push(() => facilitator.close());
    // by the time the first request is answered, a prompted attempt has been made or is under way
    let status = 503;
    for (let i = 0; i < 50 && status === 503; i++) {
      status = (await app.request('/api/ping')).status;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(status).toBe(402);
  });
});

describe('the facilitator recovers', () => {
  it('fails its first answers, and the seller is ready once it answers properly', async () => {
    const facilitator = await startFacilitator({ failFirst: 3 });
    cleanups.push(() => facilitator.close());
    const { app, logs } = await sellerAt(facilitator.url);
    expect((await app.request('/api/ping')).status).toBe(503);
    await untilReady(app);
    expect((await app.request('/api/ping')).status).toBe(402);
    expect(facilitator.supportedRequests()).toBeGreaterThanOrEqual(4);
    const text = logs.join('\n');
    expect(text).toContain('"ready":false');
    expect(text).toContain('"ready":true');
  });

  it('stops asking once it is ready', async () => {
    const facilitator = await startFacilitator();
    cleanups.push(() => facilitator.close());
    const { app } = await sellerAt(facilitator.url);
    await untilReady(app);
    const asked = facilitator.supportedRequests();
    for (let i = 0; i < 5; i++) await app.request('/api/ping');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(facilitator.supportedRequests()).toBe(asked);
  });

  it('does not let a failing facilitator answer a payment with a stack trace or an internal error', async () => {
    const facilitator = await startFacilitator({ failFirst: 1_000 });
    cleanups.push(() => facilitator.close());
    const { app } = await sellerAt(facilitator.url);
    const response = await app.request('/api/ping', { headers: { 'PAYMENT-SIGNATURE': 'x'.repeat(60) } });
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(text).toBe('{"error":"facilitator_unavailable"}');
  });
});
