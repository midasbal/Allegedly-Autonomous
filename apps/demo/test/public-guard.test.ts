import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { CLIENT_IP_HEADER, PROXY_HEADER, clientOf, proxyGuard } from '../src/public/guard.js';
import { createPublicRoot } from '../src/public/root.js';

// The shared secret header. A route added anywhere must be behind it, so the tests run the guard over a root with several kinds
// of route: a plain one, a POST, a nested one and one nobody registered.
const SECRET = 'a-long-shared-secret-value-for-tests-0123456789';
const VERSION = '9.9.9';

const sellerLike = new Hono();
sellerLike.get('/api/ping', (c) => c.json({ pong: true, client: clientOf(c) }));
sellerLike.get('/receipts/:id', (c) => c.json({ id: c.req.param('id') }));
sellerLike.get('/health', (c) => c.json({ leaked: 'the seller own health, which says more than ok' }));
const sponsorLike = new Hono();
sponsorLike.post('/sponsor/challenge', (c) => c.json({ ok: 'challenge' }));
sponsorLike.get('/sponsor/info', (c) => c.json({ ok: 'info' }));

const root = createPublicRoot({ secret: SECRET, version: VERSION, apps: [sponsorLike, sellerLike] });
const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  root.request(path, { method, headers });

describe('the shared secret header', () => {
  const routes: [string, string][] = [
    ['GET', '/api/ping'],
    ['GET', '/receipts/abc'],
    ['POST', '/sponsor/challenge'],
    ['GET', '/sponsor/info'],
    ['GET', '/nothing/here'],
    ['GET', '/'],
    ['GET', '/receipts'],
    ['POST', '/api/ping'],
    ['DELETE', '/sponsor/info'],
  ];

  it('refuses every route but the health check when the header is missing', async () => {
    for (const [method, path] of routes) {
      const response = await get(path, {}, method);
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(await response.json()).toEqual({ error: 'refused', reason: 'proxy_unauthorized' });
    }
  });

  it('refuses a wrong value, of any length, a value that is only a prefix of the secret, and an empty one', async () => {
    const wrong = [
      'nope',
      SECRET.slice(0, -1),
      `${SECRET}x`,
      SECRET.toUpperCase(),
      '',
      ' '.repeat(10),
      'x'.repeat(600),
    ];
    for (const value of wrong) {
      for (const [method, path] of routes.slice(0, 4)) {
        const response = await get(path, { [PROXY_HEADER]: value }, method);
        expect(response.status, `${method} ${path} with ${value.length} characters`).toBe(401);
      }
    }
  });

  it('says the same thing for a missing header and a wrong one: it does not tell which', async () => {
    const missing = await (await get('/api/ping')).text();
    const wrong = await (await get('/api/ping', { [PROXY_HEADER]: 'wrong' })).text();
    expect(missing).toBe(wrong);
    expect(missing).not.toContain(SECRET);
  });

  it('serves the routes with the right value', async () => {
    const ok = { [PROXY_HEADER]: SECRET };
    expect((await get('/api/ping', ok)).status).toBe(200);
    expect((await get('/receipts/abc', ok)).status).toBe(200);
    expect((await get('/sponsor/info', ok)).status).toBe(200);
    expect((await get('/sponsor/challenge', ok, 'POST')).status).toBe(200);
    // an unknown route is a 404 behind the guard, not a 401: the guard has nothing to hide there
    expect((await get('/nothing/here', ok)).status).toBe(404);
  });

  it('compares in constant time: the comparison is of fixed-length digests, never of the secret itself', async () => {
    // the guard hashes both sides; a source check keeps it that way
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/public/guard.ts', import.meta.url), 'utf8');
    expect(source).toContain('timingSafeEqual(digest(given), expected)');
    expect(source).not.toMatch(/given\s*===\s*options\.secret|===\s*given/);
  });
});

describe('the health check', () => {
  it('needs no header and says only "ok" and the version', async () => {
    const response = await get('/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, version: VERSION });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('is the seller own health route that is shadowed, so its detail is never served', async () => {
    const body = await (await get('/health', { [PROXY_HEADER]: SECRET })).text();
    expect(body).not.toContain('leaked');
  });

  it('answers with a header too, and takes no side effect', async () => {
    const response = await get('/health', { [PROXY_HEADER]: 'anything' });
    expect(response.status).toBe(200);
  });
});

describe('the client address', () => {
  const ok = (extra: Record<string, string> = {}) => ({ [PROXY_HEADER]: SECRET, ...extra });

  it('is the one the website forwards, believed only because the secret came with it', async () => {
    const response = await get('/api/ping', ok({ [CLIENT_IP_HEADER]: '203.0.113.7' }));
    expect(await response.json()).toMatchObject({ client: '203.0.113.7' });
  });

  it('cannot be set by a request without the secret', async () => {
    const response = await get('/api/ping', { [CLIENT_IP_HEADER]: '203.0.113.7' });
    expect(response.status).toBe(401);
  });

  it('ignores what a platform puts in the forwarding headers', async () => {
    const response = await get(
      '/api/ping',
      ok({
        'x-forwarded-for': '198.51.100.1, 198.51.100.2',
        'x-real-ip': '198.51.100.3',
        forwarded: 'for=198.51.100.4',
      }),
    );
    expect(await response.json()).toMatchObject({ client: 'unknown' });
  });

  it('is "unknown" when it is not an address, and an IPv6 address stands for its /64', async () => {
    expect(
      await (await get('/api/ping', ok({ [CLIENT_IP_HEADER]: 'not an address; drop table' }))).json(),
    ).toMatchObject({
      client: 'unknown',
    });
    const v6 = await (
      await get('/api/ping', ok({ [CLIENT_IP_HEADER]: '2001:db8:1:2:aaaa:bbbb:cccc:dddd' }))
    ).json();
    expect(v6).toMatchObject({ client: '2001:db8:1:2::/64' });
  });

  it('the guard on its own: the exempt paths and nothing else skip it', async () => {
    const app = new Hono();
    app.use('*', proxyGuard({ secret: SECRET, exempt: ['/health', '/status'] }));
    app.get('/health', (c) => c.text('ok'));
    app.get('/status', (c) => c.text('ok'));
    app.get('/health/deep', (c) => c.text('secret detail'));
    expect((await app.request('/status')).status).toBe(200);
    expect((await app.request('/health/deep')).status).toBe(401);
    expect((await app.request('/health/')).status).toBe(401);
  });
});
