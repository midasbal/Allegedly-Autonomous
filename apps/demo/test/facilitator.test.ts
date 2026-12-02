// Tests of the facilitator service's edge. The official x402 facilitator does the checking and the settling; here it
// is replaced by a small recording stand-in, which is test code only. The real verify and settle against Base Sepolia
// are exercised by the live test.
import { describe, expect, it } from 'vitest';
import { createFacilitatorApp, type FacilitatorLike } from '../src/facilitator.js';

const PAYEE = '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f';
const requirements = (patch: Record<string, unknown> = {}) => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: PAYEE,
  ...patch,
});
const body = (patch: Record<string, unknown> = {}, req: Record<string, unknown> = {}) =>
  JSON.stringify({
    x402Version: 2,
    paymentPayload: {
      x402Version: 2,
      payload: { signature: '0xSECRETSIGNATURE', authorization: { nonce: '0xNONCE' } },
    },
    paymentRequirements: requirements(req),
    ...patch,
  });
const post = (
  app: ReturnType<typeof createFacilitatorApp>,
  path: string,
  text: string,
  headers: Record<string, string> = {},
) =>
  app.request(path, {
    method: 'POST',
    body: text,
    headers: { 'content-type': 'application/json', ...headers },
  });

function stand() {
  const calls: string[] = [];
  const events: string[] = [];
  let settling = 0;
  let overlap = 0;
  const facilitator: FacilitatorLike = {
    getSupported: () => ({
      kinds: [
        { x402Version: 2, scheme: 'exact', network: 'eip155:84532' },
        { x402Version: 2, scheme: 'exact', network: 'eip155:8453' },
        { x402Version: 1, scheme: 'exact', network: 'base' },
      ],
      extensions: [],
      signers: { 'eip155:*': ['0xSIGNER'] },
    }),
    verify: async () => (calls.push('verify'), { isValid: true, payer: '0xPAYER' }),
    settle: async () => {
      calls.push('settle');
      settling += 1;
      overlap = Math.max(overlap, settling);
      await new Promise((r) => setTimeout(r, 15));
      settling -= 1;
      return {
        success: true,
        transaction: `0x${'ab'.repeat(32)}`,
        network: 'eip155:84532',
        payer: '0xPAYER',
      };
    },
  };
  return { facilitator, calls, events, overlap: () => overlap };
}
const quiet = (events: string[]) => (level: string, msg: string, fields?: Record<string, unknown>) =>
  void events.push(JSON.stringify({ level, msg, ...fields }));

describe('the facilitator service', () => {
  it('advertises only the networks it serves, and only on the current protocol version', async () => {
    const s = stand();
    const app = createFacilitatorApp({ facilitator: s.facilitator, log: quiet(s.events) });
    const supported = await (await app.request('/supported')).json();
    expect(supported.kinds).toEqual([{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }]);
    expect(supported.signers).toEqual({ 'eip155:*': ['0xSIGNER'] });
  });

  it('passes a valid request to the facilitator and returns what it says', async () => {
    const s = stand();
    const app = createFacilitatorApp({ facilitator: s.facilitator, log: quiet(s.events) });
    const verified = await post(app, '/verify', body());
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ isValid: true, payer: '0xPAYER' });
    const settled = await post(app, '/settle', body());
    expect(settled.status).toBe(200);
    expect(await settled.json()).toMatchObject({ success: true, network: 'eip155:84532' });
    expect(s.calls).toEqual(['verify', 'settle']);
  });

  describe('input checks, before the facilitator sees anything', () => {
    it.each([
      ['not JSON', 'nope', 400],
      ['an array', '[]', 400],
      ['no payload', JSON.stringify({ paymentRequirements: requirements() }), 400],
      [
        'a payload that is a string',
        JSON.stringify({ paymentPayload: 'x', paymentRequirements: requirements() }),
        400,
      ],
      ['a network it does not serve', body({}, { network: 'eip155:8453' }), 400],
      ['a version 1 network name', body({}, { network: 'base' }), 400],
      ['no network', body({}, { network: undefined }), 400],
      ['an amount over the cap', body({}, { amount: '100001' }), 400],
      ['an amount with an exponent', body({}, { amount: '1e3' }), 400],
      ['a negative amount', body({}, { amount: '-1' }), 400],
      ['an amount as a number', body({}, { amount: 1000 }), 400],
      ['a recipient that is not an address', body({}, { payTo: 'bob' }), 400],
    ])('refuses %s', async (_label, text, status) => {
      const s = stand();
      const app = createFacilitatorApp({ facilitator: s.facilitator, log: quiet(s.events) });
      for (const path of ['/verify', '/settle']) expect((await post(app, path, text)).status).toBe(status);
      expect(s.calls).toEqual([]);
    });

    it('refuses a body that is not declared as JSON, and a body that is too large', async () => {
      const s = stand();
      const app = createFacilitatorApp({ facilitator: s.facilitator, log: quiet(s.events) });
      const plain = await app.request('/verify', {
        method: 'POST',
        body: body(),
        headers: { 'content-type': 'text/plain' },
      });
      expect(plain.status).toBe(415);
      const big = await post(app, '/verify', body({ padding: 'x'.repeat(70_000) }));
      expect(big.status).toBe(413);
      expect(s.calls).toEqual([]);
    });

    it('serves only the recipients it was given, so its gas serves one seller', async () => {
      const s = stand();
      const app = createFacilitatorApp({
        facilitator: s.facilitator,
        log: quiet(s.events),
        payToAllow: [PAYEE.toLowerCase()],
      });
      expect((await post(app, '/settle', body())).status).toBe(200);
      const other = await post(
        app,
        '/settle',
        body({}, { payTo: '0x000000000000000000000000000000000000dEaD' }),
      );
      expect(other.status).toBe(403);
      expect(s.calls).toEqual(['settle']);
    });

    it('takes each path with one method only', async () => {
      const s = stand();
      const app = createFacilitatorApp({ facilitator: s.facilitator, log: quiet(s.events) });
      expect((await app.request('/verify')).status).toBe(405);
      expect((await app.request('/settle', { method: 'PUT' })).status).toBe(405);
      expect((await app.request('/supported', { method: 'POST' })).status).toBe(405);
      expect((await app.request('/nowhere')).status).toBe(404);
    });
  });

  describe('the bearer token', () => {
    const token = 'a-long-enough-bearer-token-for-tests';
    it('is required on every path but /health when one is set', async () => {
      const s = stand();
      const app = createFacilitatorApp({
        facilitator: s.facilitator,
        log: quiet(s.events),
        authToken: token,
      });
      expect((await app.request('/health')).status).toBe(200);
      expect((await app.request('/supported')).status).toBe(401);
      expect((await post(app, '/verify', body())).status).toBe(401);
      expect((await post(app, '/verify', body(), { authorization: 'Bearer wrong' })).status).toBe(401);
      expect((await post(app, '/verify', body(), { authorization: token })).status).toBe(401);
      expect((await post(app, '/verify', body(), { authorization: `Bearer ${token}` })).status).toBe(200);
      expect(
        (await app.request('/supported', { headers: { authorization: `Bearer ${token}` } })).status,
      ).toBe(200);
      expect(s.calls).toEqual(['verify']);
    });
  });

  describe('load', () => {
    it('settles one payment at a time, because they share one account and one transaction counter', async () => {
      const s = stand();
      const app = createFacilitatorApp({
        facilitator: s.facilitator,
        log: quiet(s.events),
        limits: {
          verify: { capacity: 100, refillPerSecond: 100, maxKeys: 10 },
          settle: { capacity: 100, refillPerSecond: 100, maxKeys: 10 },
        },
      });
      const responses = await Promise.all(Array.from({ length: 8 }, () => post(app, '/settle', body())));
      expect(responses.every((r) => r.status === 200)).toBe(true);
      expect(s.overlap()).toBe(1);
    });

    it('turns excess settles away with 503 instead of queueing without bound', async () => {
      const s = stand();
      const app = createFacilitatorApp({
        facilitator: s.facilitator,
        log: quiet(s.events),
        limits: {
          verify: { capacity: 100, refillPerSecond: 100, maxKeys: 10 },
          settle: { capacity: 1000, refillPerSecond: 1000, maxKeys: 10 },
        },
      });
      const responses = await Promise.all(Array.from({ length: 60 }, () => post(app, '/settle', body())));
      const statuses = responses.map((r) => r.status);
      expect(statuses.filter((s2) => s2 === 503).length).toBeGreaterThan(0);
      expect(statuses.filter((s2) => s2 === 200).length).toBeGreaterThan(0);
    });

    it('throttles a caller over its allowance', async () => {
      const s = stand();
      const app = createFacilitatorApp({
        facilitator: s.facilitator,
        log: quiet(s.events),
        limits: {
          verify: { capacity: 2, refillPerSecond: 0.001, maxKeys: 10 },
          settle: { capacity: 1, refillPerSecond: 0.001, maxKeys: 10 },
        },
      });
      expect((await post(app, '/verify', body())).status).toBe(200);
      expect((await post(app, '/verify', body())).status).toBe(200);
      const third = await post(app, '/verify', body());
      expect(third.status).toBe(429);
      expect(Number(third.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      expect((await post(app, '/settle', body())).status).toBe(200);
      expect((await post(app, '/settle', body())).status).toBe(429);
    });
  });

  describe('failure and logging', () => {
    it('answers an unexpected error with a bare code, and logs its kind, not the request', async () => {
      const s = stand();
      s.facilitator.verify = async () => {
        throw new Error('rpc exploded');
      };
      const app = createFacilitatorApp({ facilitator: s.facilitator, log: quiet(s.events) });
      const response = await post(app, '/verify', body());
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'internal_error' });
      const text = s.events.join('\n');
      expect(text).toContain('"name":"Error"');
      expect(text).not.toContain('    at ');
    });

    it('never logs the payment, its signature or its nonce', async () => {
      const s = stand();
      const app = createFacilitatorApp({ facilitator: s.facilitator, log: quiet(s.events) });
      await post(app, '/verify', body());
      await post(app, '/settle', body());
      const text = s.events.join('\n');
      expect(text).not.toContain('SECRETSIGNATURE');
      expect(text).not.toContain('0xNONCE');
      expect(text).toContain('"msg":"settle"');
    });
  });
});
