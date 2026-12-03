import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  createCardFetcher,
  checkCardUrl,
  isPublicAddress,
  type CardTransport,
  type CardTransportResponse,
} from '../src/node.js';

// No network is used here. The resolver and the transport are substituted, so what is tested is the logic that decides which
// addresses are connected to, what is done on a redirect, and how much is read, with a transport that records every attempt.

describe('which addresses may be connected to', () => {
  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '140.82.112.3',
    '172.15.255.255',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '169.253.1.1',
    '198.17.255.255',
    '198.20.0.1',
    '223.255.255.255',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
    '2a00:1450:4001:81b::200e',
    '::ffff:8.8.8.8',
    '::ffff:808:808',
    '64:ff9b::808:808',
  ])('%s is public', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    // IPv4: this network, loopback, private, link-local and the metadata address, CGNAT, reserved, multicast, broadcast
    '0.0.0.0',
    '0.1.2.3',
    '10.0.0.1',
    '10.255.255.255',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '169.254.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '192.168.255.255',
    '100.64.0.1',
    '100.127.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    // IPv6: unspecified, loopback, link-local, unique local (which holds the AWS metadata address), multicast
    '::',
    '::1',
    'fe80::1',
    'fe80::1%eth0',
    'febf::1',
    'fc00::1',
    'fd00:ec2::254',
    'fdff:ffff::1',
    'ff02::1',
    'ff00::',
    // IPv6 forms that carry an IPv4 address are judged as that address
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:192.168.1.1',
    '64:ff9b::7f00:1',
    '64:ff9b::a9fe:a9fe',
    '64:ff9b:1::1',
    '::127.0.0.1',
    '::1.2.3.4',
    // other special IPv6 ranges
    '2001:db8::1',
    '2001::1',
    '2001:1::1',
    '2002:c0a8:101::1',
    '3fff::1',
    '100::1',
    '5::1',
  ])('%s is not public', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '',
    'localhost',
    'example.com',
    '1.2.3',
    '1.2.3.4.5',
    '999.1.1.1',
    '08.1.1.1',
    '1.2.3.256',
    'g::1',
    ':::',
    '1::2::3',
    'http://1.2.3.4',
    '8.8.8.8 ',
    ' 8.8.8.8',
    '0x7f.0.0.1',
    '2130706433',
  ])('%j is not an address, so it is not public', (text) => {
    expect(isPublicAddress(text)).toBe(false);
  });
});

describe('which URLs are fetched at all', () => {
  it('takes a plain https URL on the default port', () => {
    expect(checkCardUrl('https://example.org/a/b.json?x=1').hostname).toBe('example.org');
    expect(checkCardUrl('https://example.org:443/x').port).toBe('');
    expect(checkCardUrl('HTTPS://EXAMPLE.ORG/x').hostname).toBe('example.org');
  });

  it.each([
    ['http://example.org/x', 'not_https'],
    ['ftp://example.org/x', 'not_https'],
    ['file:///etc/passwd', 'not_https'],
    ['javascript:alert(1)', 'not_https'],
    ['data:text/plain,hi', 'not_https'],
    ['//example.org/x', 'bad_url'],
    ['example.org/x', 'bad_url'],
    ['', 'bad_url'],
    ['https://user@example.org/x', 'bad_url'],
    ['https://user:pass@example.org/x', 'bad_url'],
    ['https://example.org:8443/x', 'bad_url'],
    ['https://example.org:80/x', 'bad_url'],
    ['https:///x', 'bad_url'],
    ['https://intranet/x', 'bad_url'],
    ['https://localhost/x', 'bad_url'],
    [`https://example.org/${'a'.repeat(5000)}`, 'bad_url'],
  ])('refuses %j as %s', (url, code) => {
    expect(() => checkCardUrl(url)).toThrow();
    try {
      checkCardUrl(url);
    } catch (error) {
      expect((error as { code: string }).code).toBe(code);
    }
  });
});

interface Attempt {
  url: string;
  address: string;
}
/** A transport that answers from a table of URL to response, and records every connection it is asked to make. */
function fake(
  answers: Record<
    string,
    { status?: number; headers?: Record<string, string>; chunks?: Uint8Array[]; hang?: boolean }
  >,
): { transport: CardTransport; attempts: Attempt[]; closed: number[] } {
  const attempts: Attempt[] = [];
  const closed: number[] = [];
  return {
    attempts,
    closed,
    transport: (req) => {
      attempts.push({ url: req.url.toString(), address: req.address });
      const a = answers[req.url.toString()];
      if (a === undefined) return Promise.reject(new Error('connection refused'));
      if (a.hang === true) return new Promise<CardTransportResponse>(() => undefined);
      const id = attempts.length;
      return Promise.resolve({
        status: a.status ?? 200,
        headers: a.headers ?? {},
        body: (async function* () {
          for (const c of a.chunks ?? []) yield c;
        })(),
        close: () => void closed.push(id),
      });
    },
  };
}
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const resolver = (table: Record<string, string[]>) => (host: string) =>
  table[host] === undefined ? Promise.reject(new Error('NXDOMAIN')) : Promise.resolve(table[host]);

describe('the card fetcher', () => {
  const PUBLIC = {
    'cards.example': ['93.184.216.34'],
    'cdn.example': ['140.82.112.3'],
    'evil.example': ['10.0.0.5'],
    'mixed.example': ['93.184.216.34', '169.254.169.254'],
  };

  it('fetches a card and returns the raw bytes exactly as served, connecting to the checked address', async () => {
    const t = fake({ 'https://cards.example/card.json': { chunks: [bytes('{"na'), bytes('me":"x"}\n')] } });
    const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
      'https://cards.example/card.json',
    );
    expect(got).toMatchObject({ ok: true, finalUrl: 'https://cards.example/card.json', redirects: 0 });
    expect(new TextDecoder().decode((got as { bytes: Uint8Array }).bytes)).toBe('{"name":"x"}\n');
    expect(t.attempts).toEqual([{ url: 'https://cards.example/card.json', address: '93.184.216.34' }]);
    expect(t.closed).toEqual([1]);
  });

  it.each([
    ['http://cards.example/card.json', 'not_https'],
    ['https://cards.example:8443/card.json', 'bad_url'],
    ['https://u:p@cards.example/card.json', 'bad_url'],
    ['file:///etc/passwd', 'not_https'],
  ])('refuses %s before resolving or connecting', async (url, error) => {
    const t = fake({});
    let resolved = 0;
    const got = await createCardFetcher({
      resolve: (h) => (resolved++, resolver(PUBLIC)(h)),
      transport: t.transport,
    })(url);
    expect(got).toMatchObject({ ok: false, error });
    expect(resolved).toBe(0);
    expect(t.attempts).toEqual([]);
  });

  it('refuses a host that resolves to a private address, and never connects', async () => {
    const t = fake({ 'https://evil.example/c.json': { chunks: [bytes('{}')] } });
    const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
      'https://evil.example/c.json',
    );
    expect(got).toMatchObject({ ok: false, error: 'blocked_address' });
    expect(t.attempts).toEqual([]);
  });

  it('refuses a host if ANY address it resolves to is not public, even when the first is', async () => {
    const t = fake({ 'https://mixed.example/c.json': { chunks: [bytes('{}')] } });
    const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
      'https://mixed.example/c.json',
    );
    expect(got).toMatchObject({ ok: false, error: 'blocked_address' });
    expect(t.attempts).toEqual([]);
  });

  it.each([
    'https://127.0.0.1/x',
    'https://[::1]/x',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/x',
    'https://[fd00:ec2::254]/x',
    'https://[::ffff:127.0.0.1]/x',
    'https://0.0.0.0/x',
    'https://192.168.1.1/x',
  ])('refuses the address literal %s without resolving anything', async (url) => {
    const t = fake({});
    let resolved = 0;
    const got = await createCardFetcher({
      resolve: (h) => (resolved++, resolver(PUBLIC)(h)),
      transport: t.transport,
    })(url);
    expect(got).toMatchObject({ ok: false, error: 'blocked_address' });
    expect(resolved).toBe(0);
    expect(t.attempts).toEqual([]);
  });

  it('connects to a public address literal, and only to it', async () => {
    const t = fake({ 'https://93.184.216.34/c.json': { chunks: [bytes('{}')] } });
    const got = await createCardFetcher({ transport: t.transport })('https://93.184.216.34/c.json');
    expect(got.ok).toBe(true);
    expect(t.attempts).toEqual([{ url: 'https://93.184.216.34/c.json', address: '93.184.216.34' }]);
  });

  it('reports a name that does not resolve, and one that resolves to nothing', async () => {
    const t = fake({});
    expect(
      await createCardFetcher({ resolve: resolver({}), transport: t.transport })('https://nowhere.example/x'),
    ).toMatchObject({ ok: false, error: 'dns_failed' });
    expect(
      await createCardFetcher({ resolve: () => Promise.resolve([]), transport: t.transport })(
        'https://empty.example/x',
      ),
    ).toMatchObject({ ok: false, error: 'dns_failed' });
    expect(t.attempts).toEqual([]);
  });

  describe('redirects', () => {
    it('follows a redirect, checking the new URL as strictly as the first, and counts it', async () => {
      const t = fake({
        'https://cards.example/a': { status: 302, headers: { location: 'https://cdn.example/b.json' } },
        'https://cdn.example/b.json': { chunks: [bytes('{"ok":1}')] },
      });
      const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
        'https://cards.example/a',
      );
      expect(got).toMatchObject({ ok: true, finalUrl: 'https://cdn.example/b.json', redirects: 1 });
      expect(t.attempts.map((a) => a.address)).toEqual(['93.184.216.34', '140.82.112.3']);
      // every response was closed, the redirect included
      expect(t.closed).toEqual([1, 2]);
    });

    it('follows a relative redirect', async () => {
      const t = fake({
        'https://cards.example/a': { status: 301, headers: { location: '/b/c.json' } },
        'https://cards.example/b/c.json': { chunks: [bytes('{}')] },
      });
      const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
        'https://cards.example/a',
      );
      expect(got).toMatchObject({ ok: true, redirects: 1, finalUrl: 'https://cards.example/b/c.json' });
    });

    it.each([
      ['to http', 'http://cdn.example/b.json', 'not_https'],
      ['to a host that resolves inside', 'https://evil.example/b.json', 'blocked_address'],
      ['to a loopback literal', 'https://127.0.0.1/b.json', 'blocked_address'],
      ['to the metadata address', 'https://169.254.169.254/latest/meta-data/', 'blocked_address'],
      ['to another port', 'https://cdn.example:8443/b.json', 'bad_url'],
      ['to a URL with user info', 'https://u:p@cdn.example/b.json', 'bad_url'],
      ['to a file', 'file:///etc/passwd', 'not_https'],
    ])('refuses a redirect %s, and never connects to it', async (_name, target, error) => {
      const t = fake({ 'https://cards.example/a': { status: 302, headers: { location: target } } });
      const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
        'https://cards.example/a',
      );
      expect(got).toMatchObject({ ok: false, error });
      expect(t.attempts).toHaveLength(1);
    });

    it('allows two redirects and refuses a third', async () => {
      const t = fake({
        'https://cards.example/1': { status: 302, headers: { location: 'https://cards.example/2' } },
        'https://cards.example/2': { status: 302, headers: { location: 'https://cards.example/3' } },
        'https://cards.example/3': { status: 302, headers: { location: 'https://cards.example/4' } },
        'https://cards.example/4': { chunks: [bytes('{}')] },
      });
      const fetcher = createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport });
      // 3 and 2 reach the card in one and two redirects; 1 would need three
      expect(await fetcher('https://cards.example/3')).toMatchObject({ ok: true, redirects: 1 });
      expect(await fetcher('https://cards.example/2')).toMatchObject({ ok: true, redirects: 2 });
      expect(await fetcher('https://cards.example/1')).toMatchObject({
        ok: false,
        error: 'too_many_redirects',
      });
    });

    it('stops a redirect loop', async () => {
      const t = fake({
        'https://cards.example/loop': { status: 302, headers: { location: 'https://cards.example/loop' } },
      });
      const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
        'https://cards.example/loop',
      );
      expect(got).toMatchObject({ ok: false, error: 'too_many_redirects' });
      expect(t.attempts).toHaveLength(3);
    });

    it('refuses a redirect with no Location', async () => {
      const t = fake({ 'https://cards.example/a': { status: 302 } });
      expect(
        await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
          'https://cards.example/a',
        ),
      ).toMatchObject({ ok: false, error: 'http_status' });
    });

    it('re-checks DNS on the redirect: a name that was public for the first request and is private now is refused', async () => {
      let calls = 0;
      const t = fake({
        'https://cards.example/a': { status: 302, headers: { location: 'https://cards.example/b' } },
        'https://cards.example/b': { chunks: [bytes('{}')] },
      });
      // the same host name answers a public address first and a private one the second time
      const rebinding = () => Promise.resolve(++calls === 1 ? ['93.184.216.34'] : ['10.0.0.9']);
      const got = await createCardFetcher({ resolve: rebinding, transport: t.transport })(
        'https://cards.example/a',
      );
      expect(got).toMatchObject({ ok: false, error: 'blocked_address' });
      expect(t.attempts).toHaveLength(1);
    });
  });

  describe('size', () => {
    it('refuses a card over the cap while it is arriving, without reading the rest', async () => {
      let produced = 0;
      const transport: CardTransport = () =>
        Promise.resolve({
          status: 200,
          headers: {},
          body: (async function* () {
            for (;;) {
              produced++;
              yield new Uint8Array(100 * 1024);
              if (produced > 100) return;
            }
          })(),
          close: () => undefined,
        });
      const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport })(
        'https://cards.example/big',
      );
      expect(got).toMatchObject({ ok: false, error: 'too_large' });
      // 300 KB is three chunks of 100 KB and the fourth crosses the cap: nothing after that was pulled
      expect(produced).toBeLessThanOrEqual(4);
    });

    it('refuses on a declared length over the cap before reading anything', async () => {
      const t = fake({
        'https://cards.example/big': {
          headers: { 'content-length': String(300 * 1024 + 1) },
          chunks: [bytes('{}')],
        },
      });
      expect(
        await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
          'https://cards.example/big',
        ),
      ).toMatchObject({ ok: false, error: 'too_large' });
    });

    it('takes a card of exactly the cap, and not one byte more', async () => {
      const exact = new Uint8Array(300 * 1024).fill(0x20);
      const over = new Uint8Array(300 * 1024 + 1).fill(0x20);
      const t = fake({
        'https://cards.example/exact': { chunks: [exact] },
        'https://cards.example/over': { chunks: [over] },
      });
      const fetcher = createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport });
      expect(await fetcher('https://cards.example/exact')).toMatchObject({ ok: true });
      expect(await fetcher('https://cards.example/over')).toMatchObject({ ok: false, error: 'too_large' });
    });
  });

  it('refuses a non-200 answer', async () => {
    const t = fake({
      'https://cards.example/404': { status: 404, chunks: [bytes('no')] },
      'https://cards.example/500': { status: 500 },
      'https://cards.example/204': { status: 204 },
    });
    const fetcher = createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport });
    for (const path of ['404', '500', '204'])
      expect(await fetcher(`https://cards.example/${path}`)).toMatchObject({
        ok: false,
        error: 'http_status',
      });
  });

  it('refuses a compressed body, because the hash is over the bytes as served', async () => {
    const t = fake({
      'https://cards.example/z': { headers: { 'content-encoding': 'gzip' }, chunks: [bytes('x')] },
      'https://cards.example/i': { headers: { 'content-encoding': 'identity' }, chunks: [bytes('{}')] },
    });
    const fetcher = createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport });
    expect(await fetcher('https://cards.example/z')).toMatchObject({ ok: false, error: 'compressed' });
    expect(await fetcher('https://cards.example/i')).toMatchObject({ ok: true });
  });

  describe('time', () => {
    it('gives up when the connection never answers', async () => {
      const t = fake({ 'https://cards.example/slow': { hang: true } });
      const started = Date.now();
      const got = await createCardFetcher({
        resolve: resolver(PUBLIC),
        transport: t.transport,
        timeoutMs: 80,
      })('https://cards.example/slow');
      expect(got).toMatchObject({ ok: false, error: 'timeout' });
      expect(Date.now() - started).toBeLessThan(1500);
    });

    it('gives up when the name never resolves', async () => {
      const got = await createCardFetcher({
        resolve: () => new Promise(() => undefined),
        transport: fake({}).transport,
        timeoutMs: 80,
      })('https://cards.example/x');
      expect(got).toMatchObject({ ok: false, error: 'timeout' });
    });

    it('gives up when the body stalls after it started', async () => {
      const transport: CardTransport = () =>
        Promise.resolve({
          status: 200,
          headers: {},
          body: (async function* () {
            yield bytes('{"a":');
            await new Promise(() => undefined);
          })(),
          close: () => undefined,
        });
      const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport, timeoutMs: 80 })(
        'https://cards.example/x',
      );
      expect(got).toMatchObject({ ok: false, error: 'timeout' });
    });

    it('the limit covers the whole fetch, redirects included', async () => {
      const transport: CardTransport = async (req) => {
        await new Promise((r) => setTimeout(r, 60));
        const n = Number(req.url.pathname.slice(1));
        return {
          status: n < 2 ? 302 : 200,
          headers: n < 2 ? { location: `https://cards.example/${n + 1}` } : {},
          body: (async function* () {
            yield bytes('{}');
          })(),
          close: () => undefined,
        };
      };
      const got = await createCardFetcher({ resolve: resolver(PUBLIC), transport, timeoutMs: 100 })(
        'https://cards.example/0',
      );
      expect(got).toMatchObject({ ok: false, error: 'timeout' });
    });
  });

  it('turns a connection that fails, and a transport that throws, into a plain refusal', async () => {
    const t = fake({});
    expect(
      await createCardFetcher({ resolve: resolver(PUBLIC), transport: t.transport })(
        'https://cards.example/none',
      ),
    ).toMatchObject({ ok: false, error: 'network' });
  });

  it('never throws, whatever it is given', async () => {
    const fetcher = createCardFetcher({ resolve: resolver(PUBLIC), transport: fake({}).transport });
    for (const url of [
      '',
      ' ',
      'https://',
      'https://[',
      '\u0000',
      'https://exa mple.org/',
      `https://${'a'.repeat(300)}.example/`,
      'javascript:1',
      'https://cards.example/%zz',
    ])
      await expect(fetcher(url)).resolves.toMatchObject({ ok: false });
  });
});

describe('the real fetcher, with no substitutes', () => {
  it('refuses localhost, loopback and the metadata address without opening a connection', async () => {
    let connections = 0;
    const listener = createServer(() => void connections++);
    await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
    try {
      const fetcher = createCardFetcher();
      for (const url of [
        'https://127.0.0.1/x',
        'https://169.254.169.254/latest/meta-data/',
        'https://[::1]/x',
        'https://0.0.0.0/x',
      ])
        expect(await fetcher(url), url).toMatchObject({ ok: false, error: 'blocked_address' });
      // "localhost" is a name with no dot: refused as such. With a trailing dot it is resolved by the system and its answer
      // (loopback) is refused; on a machine that cannot resolve it, it fails to resolve. Either way no connection is made.
      expect(await fetcher('https://localhost/x')).toMatchObject({ ok: false, error: 'bad_url' });
      const dotted = await fetcher('https://localhost./x');
      expect(dotted.ok).toBe(false);
      expect(['blocked_address', 'dns_failed']).toContain((dotted as { error: string }).error);
      // the port is refused before anything else, so a listener on a local port is never touched
      const port = (listener.address() as { port: number }).port;
      expect(await fetcher(`https://127.0.0.1:${port}/x`)).toMatchObject({ ok: false, error: 'bad_url' });
      expect(connections).toBe(0);
    } finally {
      await new Promise<void>((done) => listener.close(() => done()));
    }
  });
});
