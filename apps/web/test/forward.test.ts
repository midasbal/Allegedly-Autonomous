import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_REQUEST_BYTES, ROUTES, clientAddress, forward, type ForwardEnv } from '../src/lib/forward';

// The forwarding: what it allows, what it adds on the server, what it never passes on. The service is a recording stand-in.
const SECRET = 'a-secret-that-must-never-reach-a-browser-0123456789';
const BASE = 'https://aa-backend.example.up.railway.app';
const ENV: ForwardEnv = { AA_API_URL: BASE, AA_PROXY_SECRET: SECRET, VERCEL: '1' };
const ID = 'a'.repeat(64);

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: string | undefined;
}

function stand(
  answer: () => Response = () =>
    new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }),
) {
  const seen: Seen[] = [];
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: init?.body as string | undefined,
    });
    return Promise.resolve(answer());
  }) as typeof fetch;
  return { seen, fetchImpl };
}

const call = (
  method: string,
  segments: string[],
  init: { headers?: Record<string, string>; body?: string } = {},
  env: ForwardEnv = ENV,
  fetchImpl?: typeof fetch,
) =>
  forward(
    new Request(`https://site.example/api/aa/${segments.join('/')}`, {
      method,
      headers: init.headers,
      ...(init.body !== undefined ? { body: init.body } : {}),
    }),
    segments,
    {
      env,
      ...(fetchImpl ? { fetchImpl } : {}),
    },
  );
const json = { 'content-type': 'application/json' };

describe('the allow-list', () => {
  const allowed: [string, string[]][] = [
    ['GET', ['health']],
    ['GET', ['sponsor', 'info']],
    ['POST', ['sponsor', 'challenge']],
    ['POST', ['sponsor', 'transaction']],
    ['POST', ['sponsor', 'report']],
    ['GET', ['api', 'ping']],
    ['GET', ['receipts', ID]],
  ];

  it('is exactly the seven calls the app makes', async () => {
    expect(ROUTES).toHaveLength(7);
    for (const [method, segments] of allowed) {
      const s = stand();
      const r = await call(
        method,
        segments,
        method === 'POST' ? { headers: json, body: '{}' } : {},
        ENV,
        s.fetchImpl,
      );
      expect(r.status, `${method} ${segments.join('/')}`).toBe(200);
      expect(s.seen).toHaveLength(1);
      expect(s.seen[0]!.url).toBe(`${BASE}/${segments.join('/')}`);
    }
  });

  it('forwards each of them with its own method', async () => {
    for (const [method, segments] of allowed) {
      const s = stand();
      await call(method, segments, method === 'POST' ? { headers: json, body: '{}' } : {}, ENV, s.fetchImpl);
      expect(s.seen[0]!.method).toBe(method);
    }
  });

  it('answers 404 for everything else, and never contacts the service', async () => {
    const refused: [string, string[]][] = [
      ['POST', ['health']],
      ['GET', ['sponsor', 'challenge']],
      ['GET', ['sponsor', 'transaction']],
      ['POST', ['sponsor', 'info']],
      ['POST', ['api', 'ping']],
      ['GET', ['api', 'report']],
      ['GET', ['receipts']],
      ['GET', ['receipts', 'abc']],
      ['GET', ['receipts', ID.toUpperCase()]],
      ['GET', ['receipts', `${ID}0`]],
      ['GET', ['receipts', ID, 'extra']],
      ['GET', ['receipt-log']],
      ['GET', ['receipt-log', 'anchors']],
      ['GET', ['sponsor']],
      ['GET', ['sponsor', 'info', 'x']],
      ['GET', ['..', 'health']],
      ['GET', ['health', '..', 'sponsor', 'info']],
      ['GET', []],
      ['PUT', ['sponsor', 'report']],
      ['DELETE', ['sponsor', 'info']],
      ['PATCH', ['health']],
    ];
    for (const [method, segments] of refused) {
      const s = stand();
      const r = await call(
        method,
        segments,
        method === 'POST' || method === 'PUT' ? { headers: json, body: '{}' } : {},
        ENV,
        s.fetchImpl,
      );
      expect(r.status, `${method} /${segments.join('/')}`).toBe(404);
      expect(await r.json()).toEqual({ error: 'refused', reason: 'not_found' });
      expect(s.seen, `${method} /${segments.join('/')}`).toHaveLength(0);
    }
  });

  it('answers 404 before it reads anything else: not even the configuration', async () => {
    const s = stand();
    const r = await call('GET', ['nothing'], {}, {}, s.fetchImpl);
    expect(r.status).toBe(404);
    expect(s.seen).toHaveLength(0);
  });

  it('ignores the query string: nothing the visitor appends reaches the service', async () => {
    const s = stand();
    await forward(
      new Request('https://site.example/api/aa/sponsor/info?admin=1&x=../../health'),
      ['sponsor', 'info'],
      { env: ENV, fetchImpl: s.fetchImpl },
    );
    expect(s.seen[0]!.url).toBe(`${BASE}/sponsor/info`);
  });
});

describe('the secret and the client address, added on the server', () => {
  it('adds X-AA-Proxy to every forwarded call', async () => {
    const s = stand();
    await call('GET', ['health'], {}, ENV, s.fetchImpl);
    expect(s.seen[0]!.headers.get('x-aa-proxy')).toBe(SECRET);
  });

  it('never returns the secret to the browser: not in a body, not in a header, not on an error', async () => {
    const echo = stand(
      () =>
        new Response(JSON.stringify({ error: 'refused', reason: 'proxy_unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json', 'x-aa-proxy': SECRET, 'set-cookie': `s=${SECRET}` },
        }),
    );
    const r = await call('GET', ['sponsor', 'info'], {}, ENV, echo.fetchImpl);
    expect(JSON.stringify([...r.headers])).not.toContain(SECRET);
    expect(await r.text()).not.toContain(SECRET);
    // and a visitor who sends their own X-AA-Proxy gets it replaced, not echoed
    const s = stand();
    await call('GET', ['health'], { headers: { 'x-aa-proxy': 'visitor-value' } }, ENV, s.fetchImpl);
    expect(s.seen[0]!.headers.get('x-aa-proxy')).toBe(SECRET);
  });

  it('takes the client address from the platform on Vercel, and from nothing a visitor can set', async () => {
    const s = stand();
    await call(
      'GET',
      ['health'],
      {
        headers: {
          'x-vercel-forwarded-for': '203.0.113.7',
          'x-forwarded-for': '198.51.100.1',
          'x-aa-client-ip': '198.51.100.9',
        },
      },
      ENV,
      s.fetchImpl,
    );
    expect(s.seen[0]!.headers.get('x-aa-client-ip')).toBe('203.0.113.7');
    const t = stand();
    await call(
      'GET',
      ['health'],
      { headers: { 'x-real-ip': '203.0.113.8', 'x-aa-client-ip': '198.51.100.9' } },
      ENV,
      t.fetchImpl,
    );
    expect(t.seen[0]!.headers.get('x-aa-client-ip')).toBe('203.0.113.8');
  });

  it('off Vercel it forwards no address at all, because there a visitor can set every one of those headers', async () => {
    const s = stand();
    await call(
      'GET',
      ['health'],
      {
        headers: {
          'x-forwarded-for': '198.51.100.1',
          'x-real-ip': '198.51.100.2',
          'x-aa-client-ip': '198.51.100.9',
        },
      },
      { ...ENV, VERCEL: undefined },
      s.fetchImpl,
    );
    expect(s.seen[0]!.headers.has('x-aa-client-ip')).toBe(false);
  });

  it('forwards only an address that looks like one', () => {
    const h = (v: string) => new Headers({ 'x-vercel-forwarded-for': v });
    expect(clientAddress(h('2001:db8::1'), ENV)).toBe('2001:db8::1');
    expect(clientAddress(h('not an address; drop table'), ENV)).toBeUndefined();
    expect(clientAddress(h('1.2.3.4, 5.6.7.8'), ENV)).toBeUndefined();
  });

  it('is "not configured" (503), without saying what is missing, when the URL or the secret is absent or the URL is not https', async () => {
    for (const env of [
      {},
      { AA_API_URL: BASE },
      { AA_PROXY_SECRET: SECRET },
      { ...ENV, AA_API_URL: 'http://insecure.example' },
      { ...ENV, AA_API_URL: 'not a url' },
      { ...ENV, AA_PROXY_SECRET: '' },
    ]) {
      const s = stand();
      const r = await call('GET', ['health'], {}, env, s.fetchImpl);
      expect(r.status).toBe(503);
      expect(await r.json()).toEqual({ error: 'refused', reason: 'not_configured' });
      expect(s.seen).toHaveLength(0);
    }
    // a loopback URL over http is allowed (a local run)
    const s = stand();
    expect(
      (await call('GET', ['health'], {}, { ...ENV, AA_API_URL: 'http://127.0.0.1:8080' }, s.fetchImpl))
        .status,
    ).toBe(200);
  });
});

describe('what is not passed on', () => {
  it('forwards no cookie, no authorization and none of the visitor’s other headers', async () => {
    const s = stand();
    await call(
      'POST',
      ['sponsor', 'challenge'],
      {
        headers: {
          ...json,
          cookie: 'session=abc',
          authorization: 'Bearer x',
          'x-custom': '1',
          referer: 'https://evil.example',
          origin: 'https://evil.example',
          'user-agent': 'x',
        },
        body: '{}',
      },
      ENV,
      s.fetchImpl,
    );
    const names = [...s.seen[0]!.headers.keys()].sort();
    // only what the forwarding builds: the content type and the secret (no address, since the platform sent none)
    expect(names).toEqual(['content-type', 'x-aa-proxy']);
    expect(s.seen[0]!.headers.has('cookie')).toBe(false);
  });

  it('does not return the service’s cookies or other headers', async () => {
    const s = stand(
      () =>
        new Response('{}', {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'set-cookie': 'a=b',
            'x-powered-by': 'x',
            server: 'railway',
            'access-control-allow-origin': '*',
          },
        }),
    );
    const r = await call('GET', ['health'], {}, ENV, s.fetchImpl);
    for (const name of ['set-cookie', 'x-powered-by', 'server', 'access-control-allow-origin'])
      expect(r.headers.has(name), name).toBe(false);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses a POST that is not JSON, without contacting the service', async () => {
    const s = stand();
    const r = await call(
      'POST',
      ['sponsor', 'report'],
      { headers: { 'content-type': 'text/plain' }, body: 'x' },
      ENV,
      s.fetchImpl,
    );
    expect(r.status).toBe(400);
    expect(s.seen).toHaveLength(0);
  });
});

describe('the x402 headers', () => {
  it('passes PAYMENT-SIGNATURE in to the paid route, and only there', async () => {
    const s = stand();
    await call(
      'GET',
      ['api', 'ping'],
      { headers: { 'payment-signature': 'signed-payment' } },
      ENV,
      s.fetchImpl,
    );
    expect(s.seen[0]!.headers.get('payment-signature')).toBe('signed-payment');
    const t = stand();
    await call('GET', ['health'], { headers: { 'payment-signature': 'signed-payment' } }, ENV, t.fetchImpl);
    expect(t.seen[0]!.headers.has('payment-signature')).toBe(false);
  });

  it('passes PAYMENT-REQUIRED, PAYMENT-RESPONSE and the receipt id header out', async () => {
    const s = stand(
      () =>
        new Response('{}', {
          status: 402,
          headers: {
            'content-type': 'application/json',
            'payment-required': 'AAA',
            'payment-response': 'BBB',
            'x-allegedly-receipt': ID,
            'retry-after': '5',
          },
        }),
    );
    const r = await call('GET', ['api', 'ping'], {}, ENV, s.fetchImpl);
    expect(r.status).toBe(402);
    expect(r.headers.get('payment-required')).toBe('AAA');
    expect(r.headers.get('payment-response')).toBe('BBB');
    expect(r.headers.get('x-allegedly-receipt')).toBe(ID);
    expect(r.headers.get('retry-after')).toBe('5');
  });

  it('passes the service’s status and body through unchanged (a refusal stays a refusal)', async () => {
    const s = stand(
      () =>
        new Response('{"error":"refused","reason":"budget_exhausted"}', {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const r = await call('POST', ['sponsor', 'transaction'], { headers: json, body: '{}' }, ENV, s.fetchImpl);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'refused', reason: 'budget_exhausted' });
  });
});

describe('the body cap, the timeout and a service that fails', () => {
  it('refuses a body over 16 KB, by its declared length and by what it really holds', async () => {
    const big = JSON.stringify({ x: 'a'.repeat(MAX_REQUEST_BYTES) });
    const s = stand();
    const r = await call('POST', ['sponsor', 'challenge'], { headers: json, body: big }, ENV, s.fetchImpl);
    expect(r.status).toBe(413);
    expect(await r.json()).toEqual({ error: 'refused', reason: 'body_too_large' });
    expect(s.seen).toHaveLength(0);
    // a body that lies about its length is still capped as it is read
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"x":"'));
        controller.enqueue(new Uint8Array(MAX_REQUEST_BYTES + 10).fill(97));
        controller.close();
      },
    });
    const lying = await forward(
      new Request('https://site.example/api/aa/sponsor/challenge', {
        method: 'POST',
        headers: json,
        body: stream,
        duplex: 'half',
      } as RequestInit),
      ['sponsor', 'challenge'],
      { env: ENV, fetchImpl: s.fetchImpl },
    );
    expect(lying.status).toBe(413);
    expect(s.seen).toHaveLength(0);
  });

  it('accepts a body of exactly 16 KB', async () => {
    const edge = 'x'.repeat(MAX_REQUEST_BYTES);
    const s = stand();
    const r = await call('POST', ['sponsor', 'challenge'], { headers: json, body: edge }, ENV, s.fetchImpl);
    expect(r.status).toBe(200);
    expect(s.seen[0]!.body).toHaveLength(MAX_REQUEST_BYTES);
  });

  it('answers 504 when the service takes too long, and 502 when it cannot be reached', async () => {
    const slow = ((_i: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })),
        );
      })) as unknown as typeof fetch;
    // the route's timeout is an AbortSignal.timeout; a fake clock is not needed, a signal that is already aborted is enough
    const aborting = ((_i: unknown, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return Promise.reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    }) as unknown as typeof fetch;
    const r = await call('GET', ['health'], {}, ENV, aborting);
    expect(r.status).toBe(504);
    expect(await r.json()).toEqual({ error: 'refused', reason: 'backend_timeout' });
    void slow;
    const down = (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    const d = await call('GET', ['health'], {}, ENV, down);
    expect(d.status).toBe(502);
    expect(await d.json()).toEqual({ error: 'refused', reason: 'backend_unreachable' });
  });

  it('does not follow redirects (the service never redirects; one would be a sign of something wrong)', async () => {
    let redirect: RequestRedirect | undefined;
    const s = ((_i: unknown, init?: RequestInit) => {
      redirect = init?.redirect;
      return Promise.resolve(new Response('{}'));
    }) as unknown as typeof fetch;
    await call('GET', ['health'], {}, ENV, s);
    expect(redirect).toBe('error');
  });
});

describe('the secret stays on the server', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.next') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path, out);
      else out.push(path);
    }
    return out;
  };
  const sources = walk(join(root, 'src')).filter((p) => /\.(tsx?|css|json)$/.test(p));

  it('AA_PROXY_SECRET and AA_API_URL are read in one place, and never under a NEXT_PUBLIC name', () => {
    // (the docs' pages are prose: they name the variables for a reader, and read none)
    const users = sources.filter(
      (p) =>
        !p.includes('/src/lib/docs/pages/') && /AA_PROXY_SECRET|AA_API_URL/.test(readFileSync(p, 'utf8')),
    );
    expect(users.map((p) => p.slice(root.length))).toEqual(['src/lib/forward.ts']);
    for (const p of sources)
      expect(readFileSync(p, 'utf8'), p).not.toMatch(/NEXT_PUBLIC_[A-Z_]*(?:SECRET|API_URL|PROXY)/);
    expect(readFileSync(join(root, 'next.config.ts'), 'utf8')).not.toMatch(/AA_PROXY_SECRET|AA_API_URL/);
  });

  it('no component or browser library calls the service directly: only the site’s own /api/aa', () => {
    const browser = sources.filter((p) => p.includes('/src/components/') || p.includes('/src/lib/app/'));
    // the word "Railway" may stand in a drawing's label; an address of it, and the secret's header, may not appear in browser code
    for (const p of browser)
      expect(readFileSync(p, 'utf8'), p).not.toMatch(/railway\.(?:app|com)|X-AA-Proxy|x-aa-proxy/i);
  });

  it('the forwarding route runs on the server, on every call', () => {
    const route = readFileSync(join(root, 'src/app/api/aa/[...path]/route.ts'), 'utf8');
    expect(route).toContain("runtime = 'nodejs'");
    expect(route).toContain("dynamic = 'force-dynamic'");
    expect(route).not.toContain("'use client'");
  });
});
