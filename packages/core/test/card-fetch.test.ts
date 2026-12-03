import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createCardFetcher,
  checkCardUrl,
  httpsTransport,
  isPublicAddress,
  type CardTransport,
  type CardTransportResponse,
} from '../src/node.js';
import { installEgressTripwire, isInsideByReference, type Tripwire } from './support/no-egress.js';

// No packet leaves the machine here, and that holds even if the guard under test is broken. Every fetcher is built with an
// injected resolver and an injected connector (`fake`), so no name is resolved and no socket is opened. What is tested is the
// logic that decides which addresses are connected to, what is done on a redirect, and how much is read.
//
// Two checks run after EVERY test in this file, and a mutated guard fails them without a packet leaving:
//   1. every address any fake connector was asked to connect to is judged by an independent reference (test/support/no-egress.ts),
//      and none may be inside (loopback, private, link-local, metadata, reserved, multicast);
//   2. a tripwire on `net.Socket.prototype.connect` refuses and counts any connection to a non-loopback address, and the count
//      must be zero. Real sockets are opened only to listeners this file starts on 127.0.0.1.
let tripwire: Tripwire;
/** Every address a fake connector was asked to connect to, across the whole test. */
let everyAddress: string[] = [];
/** Totals over the file, written to AA_EGRESS_REPORT when that is set (the mutation check reads them). */
const totals = {
  tests: 0,
  connectorAttemptsInsideReference: 0,
  realNonLoopbackAttempts: 0,
  selfTestRefusals: 0,
};
/** The refusals the two tripwire self-tests expect; they are counted apart so the real count is only unexpected ones. */
let expectedRefusals = 0;
beforeAll(() => void (tripwire = installEgressTripwire()));
afterAll(() => {
  tripwire.restore();
  const report = process.env['AA_EGRESS_REPORT'];
  if (report !== undefined) writeFileSync(report, `${JSON.stringify(totals)}\n`);
});
beforeEach(() => {
  everyAddress = [];
  expectedRefusals = 0;
  tripwire.nonLoopback.length = 0;
  tripwire.loopback.length = 0;
});
afterEach(() => {
  totals.tests++;
  totals.connectorAttemptsInsideReference += everyAddress.filter(isInsideByReference).length;
  totals.realNonLoopbackAttempts += tripwire.nonLoopback.length;
  totals.selfTestRefusals += expectedRefusals;
  expect(
    everyAddress.filter(isInsideByReference),
    'a connector was asked to connect to an address that is not public',
  ).toEqual([]);
  expect(tripwire.nonLoopback, 'a real connection to a non-loopback address was attempted').toEqual([]);
});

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
      everyAddress.push(req.address);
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
    let resolved = 0;
    const got = await createCardFetcher({
      resolve: (h) => (resolved++, resolver(PUBLIC)(h)),
      transport: t.transport,
    })('https://93.184.216.34/c.json');
    expect(resolved).toBe(0);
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

/** A listener on 127.0.0.1 that counts connections and drops them. The only real socket these tests open. */
async function localListener(): Promise<{
  port: number;
  connections: () => number;
  close: () => Promise<void>;
}> {
  let connections = 0;
  const listener = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  return {
    port: (listener.address() as { port: number }).port,
    connections: () => connections,
    close: () => new Promise<void>((done) => listener.close(() => done())),
  };
}
const signal = (): AbortSignal => AbortSignal.timeout(5000);
const PUBLIC_NAMES = { 'cards.example': ['93.184.216.34'] };

describe('the fetcher with an injected resolver and connector, on the addresses that matter most', () => {
  it('refuses localhost, loopback and the metadata address without opening a connection', async () => {
    const listener = await localListener();
    try {
      const t = fake({});
      // "localhost." resolves to loopback in this table: the system resolver is never asked
      const fetcher = createCardFetcher({
        resolve: resolver({ ...PUBLIC_NAMES, 'localhost.': ['127.0.0.1'] }),
        transport: t.transport,
      });
      for (const url of [
        'https://127.0.0.1/x',
        'https://169.254.169.254/latest/meta-data/',
        'https://[::1]/x',
        'https://0.0.0.0/x',
        'https://localhost./x',
      ])
        expect(await fetcher(url), url).toMatchObject({ ok: false, error: 'blocked_address' });
      // "localhost" is a name with no dot: refused as such
      expect(await fetcher('https://localhost/x')).toMatchObject({ ok: false, error: 'bad_url' });
      // the port is refused before anything else, so a listener on a local port is never touched
      expect(await fetcher(`https://127.0.0.1:${listener.port}/x`)).toMatchObject({
        ok: false,
        error: 'bad_url',
      });
      expect(t.attempts).toEqual([]);
      expect(listener.connections()).toBe(0);
    } finally {
      await listener.close();
    }
  });
});

describe('the real https transport, against local listeners only', () => {
  it('connects to the checked address and to nothing else, whatever the URL names', async () => {
    const listener = await localListener();
    try {
      // the URL names cards.example, which resolves to nothing here: the connection goes to the address it is given
      await expect(
        httpsTransport({
          url: new URL('https://cards.example/c.json'),
          port: listener.port,
          address: '127.0.0.1',
          family: 4,
          signal: signal(),
        }),
      ).rejects.toThrow();
      expect(listener.connections()).toBe(1);
      expect(tripwire.loopback.map((a) => a.host)).toContain('127.0.0.1');
      expect(tripwire.nonLoopback).toEqual([]);
    } finally {
      await listener.close();
    }
  });

  it('the tripwire catches a real connection to the metadata address and refuses it before any packet', async () => {
    // this is what the old "real fetcher" test did when the guard was removed; now it is counted and refused
    await expect(
      httpsTransport({
        url: new URL('https://169.254.169.254/latest/meta-data/'),
        address: '169.254.169.254',
        family: 4,
        signal: signal(),
      }),
    ).rejects.toThrow();
    expect(tripwire.nonLoopback.map((a) => a.host)).toEqual(['169.254.169.254']);
    // expected here: counted as a self-test refusal, and cleared so the check after the test is not tripped
    expectedRefusals += tripwire.nonLoopback.length;
    tripwire.nonLoopback.length = 0;
  });

  it('the tripwire catches a name whose pinned address is private', async () => {
    await expect(
      httpsTransport({
        url: new URL('https://evil.example/x'),
        address: '10.0.0.5',
        family: 4,
        signal: signal(),
      }),
    ).rejects.toThrow();
    expect(tripwire.nonLoopback.map((a) => a.host)).toEqual(['10.0.0.5']);
    expectedRefusals += tripwire.nonLoopback.length;
    tripwire.nonLoopback.length = 0;
  });
});
