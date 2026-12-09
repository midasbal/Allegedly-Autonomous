import { afterEach, describe, expect, it } from 'vitest';
import { replay, verifyRecorderSignature } from '@allegedly-autonomous/core';
import { RECEIPT_HEADER } from '@allegedly-autonomous/gate';
import { loadRecordedCase } from '../../../packages/core/test/support/fixtures.js';
import { RecordedChainReader } from '../../../packages/core/test/support/recorded-reader.js';
import { schemaErrors } from '../../../packages/core/test/support/schema.js';
import { paymentHeaderFor, startSeller, type TestSeller } from './support.js';

const revoked = loadRecordedCase('key-revoked');
const sellers: TestSeller[] = [];
const start = async (...args: Parameters<typeof startSeller>): Promise<TestSeller> => {
  const seller = await startSeller(...args);
  sellers.push(seller);
  return seller;
};
afterEach(async () => {
  while (sellers.length > 0) await sellers.pop()!.cleanup();
});

const pay = (s: TestSeller, header: string, headers: Record<string, string> = {}) =>
  s.app.request('/api/ping', { headers: { 'PAYMENT-SIGNATURE': header, ...headers } });

describe('the paid route', () => {
  it('answers an unpaid call with the x402 challenge, and never reaches the facilitator for it', async () => {
    const s = await start(revoked);
    const response = await s.app.request('/api/ping');
    expect(response.status).toBe(402);
    const required = JSON.parse(
      Buffer.from(response.headers.get('payment-required')!, 'base64').toString('utf8'),
    );
    expect(required.accepts[0]).toMatchObject({ scheme: 'exact', network: 'eip155:84532', amount: '10000' });
    expect(response.headers.get(RECEIPT_HEADER)).toBeNull();
    expect(s.facilitator.unexpected).toEqual([]);
  });

  it('refuses a payer whose key was revoked, with a receipt id in the header, before the facilitator is asked', async () => {
    const s = await start(revoked);
    const response = await pay(s, await paymentHeaderFor(s.app, revoked));
    expect(response.status).toBe(402);
    const id = response.headers.get(RECEIPT_HEADER);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(s.facilitator.unexpected).toEqual([]);
    expect(JSON.stringify(await response.json())).toContain('key_revoked');

    // the receipt the header points at is stored, signed by the gate's recorder, valid under the schema, and replays
    const fetched = await s.app.request(`/receipts/${id}`);
    expect(fetched.status).toBe(200);
    const receipt = await fetched.json();
    expect(receipt.id).toBe(id);
    expect(receipt.body.verdict).toEqual({ decision: 'refuse', reason: 'key_revoked' });
    expect(schemaErrors(receipt)).toEqual([]);
    expect(await verifyRecorderSignature(receipt)).toMatchObject({ present: true, ok: true });
    const report = await replay(receipt, {
      reader: new RecordedChainReader(revoked.calls),
      recorderAccountability: false,
    });
    expect(report.ok).toBe(true);
  });

  it('puts the receipt id on a refusal made by a chain failure too', async () => {
    const s = await start(revoked, { reader: new RecordedChainReader([]) });
    const response = await pay(s, await paymentHeaderFor(s.app, revoked));
    expect(response.status).toBe(402);
    expect(response.headers.get(RECEIPT_HEADER)).toMatch(/^[0-9a-f]{64}$/);
    const stored = await s.gateHealth();
    expect(stored).toBeDefined();
  });
});

describe('throttling at the web layer', () => {
  it('answers 429 with Retry-After when a payer is over its allowance, and gives the first throttle a receipt', async () => {
    const s = await start(revoked, {
      gate: { limits: { payer: { capacity: 1, refillPerSecond: 0.001, maxKeys: 10 } } },
    });
    const header = await paymentHeaderFor(s.app, revoked);
    expect((await pay(s, header)).status).toBe(402);
    const second = await pay(s, header);
    expect(second.status).toBe(429);
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(await second.json()).toEqual({ error: 'throttled', detail: 'payer' });
    const id = second.headers.get(RECEIPT_HEADER);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    const receipt = await (await s.app.request(`/receipts/${id}`)).json();
    expect(receipt.body.verdict).toEqual({ decision: 'refuse', reason: 'rate_limited', detail: 'payer' });
    // a flood after that gets 429 without a receipt, and the facilitator is never asked
    const third = await pay(s, header);
    expect(third.status).toBe(429);
    expect(third.headers.get(RECEIPT_HEADER)).toBeNull();
    expect(s.facilitator.unexpected).toEqual([]);
  });

  it('answers 429 to a client over its allowance before the gate sees the payment', async () => {
    const s = await start(revoked, {
      gate: { limits: { client: { capacity: 1, refillPerSecond: 0.001, maxKeys: 10 } } },
      seller: { remoteAddress: () => '203.0.113.7' },
    });
    const header = await paymentHeaderFor(s.app, revoked);
    expect((await pay(s, header)).status).toBe(402);
    const second = await pay(s, header);
    expect(second.status).toBe(429);
    expect(second.headers.get(RECEIPT_HEADER)).toBeNull();
    expect((await s.gateHealth()).receipts).toBe(1);
  });

  it('turns away an oversized payment header with 431', async () => {
    const s = await start(revoked);
    const response = await pay(s, 'A'.repeat(20_000));
    expect(response.status).toBe(431);
    expect((await s.gateHealth()).receipts).toBe(0);
  });
});

describe('receipt endpoints', () => {
  it('lists a receipt only once its authorization can no longer be submitted, and pages with a cursor', async () => {
    const clock = { now: revoked.nowUnix * 1000 };
    const s = await start(revoked, {
      clock,
      gate: { limits: { payer: { capacity: 100, refillPerSecond: 1, maxKeys: 10 } } },
    });
    const header = await paymentHeaderFor(s.app, revoked);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      // a receipt is content-addressed, so the same payment at the same instant is the same receipt
      clock.now += 1000;
      ids.push((await pay(s, header)).headers.get(RECEIPT_HEADER)!);
    }
    expect(new Set(ids).size).toBe(3);

    const early = await (await s.app.request('/receipts')).json();
    expect(early).toEqual({ receipts: [], next: null });
    // by id it is still available: the id is the capability
    expect((await s.app.request(`/receipts/${ids[0]}`)).status).toBe(200);

    const validBefore = Number(
      (revoked.paymentPayload as { payload: { authorization: { validBefore: string } } }).payload
        .authorization.validBefore,
    );
    clock.now = (validBefore + 120) * 1000;
    const late = await (await s.app.request('/receipts?limit=2')).json();
    expect(late.receipts).toHaveLength(2);
    expect(late.receipts[0]).toMatchObject({
      verdict: { reason: 'key_revoked' },
      settled: false,
      phase: 'verify',
    });
    expect(late.receipts[0]).not.toHaveProperty('body');
    // the cursor is opaque: it is not a receipt id, and it cannot be used as one
    expect(typeof late.next).toBe('string');
    expect(ids).not.toContain(late.next);
    expect(late.next).not.toMatch(/^[0-9a-f]{64}$/);
    expect((await s.app.request(`/receipts/${late.next}`)).status).toBe(400);
    // a receipt id is not a valid cursor, and neither is a cursor that was altered
    expect((await s.app.request(`/receipts?before=${ids[0]}`)).status).toBe(400);
    expect((await s.app.request(`/receipts?before=${late.next.slice(0, -2)}AA`)).status).toBe(400);
    const rest = await (await s.app.request(`/receipts?limit=2&before=${late.next}`)).json();
    expect(rest.receipts).toHaveLength(1);
    expect(rest.next).toBeNull();
    expect([...late.receipts, ...rest.receipts].map((r: { id: string }) => r.id).sort()).toEqual(
      [...ids].sort(),
    );
  });

  it.each([
    ['/receipts/not-an-id', 400],
    [`/receipts/${'a'.repeat(64)}`, 404],
    ['/receipts?before=zzz', 400],
    ['/nowhere', 404],
  ])('%s answers %i', async (path, status) => {
    const s = await start(revoked);
    const response = await s.app.request(path);
    expect(response.status).toBe(status);
    expect(Object.keys(await response.json())).toEqual(['error']);
  });
});

describe('a handler is served only for a route that is configured as paid', () => {
  it('does not answer GET /api/report, unpaid, when only GET /api/ping is a paid route (the public service)', async () => {
    const s = await start(revoked);
    // the payment middleware guards the routes it was given and lets every other path through: with the handler registered
    // regardless, this call would have been a 200 for anyone
    const response = await s.app.request('/api/report');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
    expect((await s.app.request('/api/report', { headers: { 'PAYMENT-SIGNATURE': 'x' } })).status).toBe(404);
    expect(s.facilitator.unexpected).toEqual([]);
  });

  it('asks for payment on GET /api/report when it is a paid route, as in the local demo', async () => {
    const s = await start(revoked, {
      seller: {
        paidRoutes: {
          'GET /api/ping': { price: '$0.01', description: 'test route' },
          'GET /api/report': { price: '$0.002', description: 'a second paid route' },
        },
      },
    });
    expect((await s.app.request('/api/report')).status).toBe(402);
    expect((await s.app.request('/api/ping')).status).toBe(402);
  });
});

describe('hardening', () => {
  it.each(['POST', 'PUT', 'DELETE', 'PATCH'])('refuses %s with 405', async (method) => {
    const s = await start(revoked);
    const response = await s.app.request('/api/ping', {
      method,
      body: method === 'DELETE' ? undefined : '{}',
    });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
  });

  it('sets no-store and the standard secure headers', async () => {
    const s = await start(revoked);
    const response = await s.app.request('/health');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('shows no stack trace and no internal detail when something fails', async () => {
    const s = await start(revoked);
    s.gateHarness.store.list = () => Promise.reject(new Error('disk exploded at /var/secret/path'));
    const response = await s.app.request('/receipts');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
    expect(s.logs.join('\n')).not.toContain('    at ');
  });

  it('logs requests as structured lines without payment data, headers or query strings', async () => {
    const s = await start(revoked);
    const header = await paymentHeaderFor(s.app, revoked);
    const payload = (
      revoked.paymentPayload as { payload: { signature: string; authorization: { nonce: string } } }
    ).payload;
    await pay(s, header, { Authorization: 'Bearer top-secret-token' });
    await s.app.request('/receipts?limit=3&before=' + 'a'.repeat(64));
    const text = s.logs.join('\n');
    expect(text).not.toContain(header);
    expect(text).not.toContain(payload.signature);
    expect(text).not.toContain(payload.authorization.nonce);
    expect(text).not.toContain('top-secret-token');
    expect(text).not.toContain('limit=3');
    expect(
      s.logs.some((line) => line.includes('"msg":"request"') && line.includes('"path":"/api/ping"')),
    ).toBe(true);
  });
});

describe('CORS', () => {
  const origin = 'https://console.example.org';

  it('lets a configured origin read receipts and see the receipt header, and nobody else', async () => {
    const s = await start(revoked, { seller: { corsOrigins: [origin] } });
    const allowed = await s.app.request('/health', { headers: { Origin: origin } });
    expect(allowed.headers.get('access-control-allow-origin')).toBe(origin);
    expect(allowed.headers.get('access-control-expose-headers')).toContain(RECEIPT_HEADER);
    const other = await s.app.request('/health', { headers: { Origin: 'https://evil.example.org' } });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    const preflight = await s.app.request('/receipts', {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET,HEAD,OPTIONS');
  });

  it('sends no CORS headers at all when no origin is configured', async () => {
    const s = await start(revoked);
    const response = await s.app.request('/health', { headers: { Origin: origin } });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});
