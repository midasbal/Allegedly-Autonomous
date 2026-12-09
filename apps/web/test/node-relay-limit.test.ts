import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChainReadError, type ChainReader } from '@allegedly-autonomous/core';
import { describe, expect, it } from 'vitest';
import { assembleReader, RELAY_LIMITED_MESSAGE } from '../src/lib/app/chain';
import { replayVerdict } from '../src/lib/app/case-model';
import { TESTNET_GENESIS } from '../src/lib/app/config';
import {
  NODE_SERVICE,
  RELAY_BURST,
  RELAY_MAX_CLIENTS,
  RELAY_METHODS,
  RELAY_REFILL_PER_SECOND,
  RelayLimiter,
  clientOf,
  relay,
  relaySegment,
} from '../src/lib/node-relay';

// The relay's limit per client: a token bucket, best effort per instance. The node is a recording stand-in and the clock is ours.

const here = fileURLToPath(new URL('.', import.meta.url));
const SEGMENT = relaySegment(20000);
const grpc = { 'content-type': 'application/grpc-web+proto' };

function recordingNode() {
  let calls = 0;
  const fetchImpl = (() => {
    calls += 1;
    return Promise.resolve(
      new Response(new Uint8Array([0, 0, 0, 0, 2, 8, 1]), {
        status: 200,
        headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': '0' },
      }),
    );
  }) as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

const request = (client: string | null, method = 'GetBlockInfo', headers: Record<string, string> = {}) =>
  relay(
    new Request(`https://site.example/api/${SEGMENT}/${NODE_SERVICE}/${method}`, {
      method: 'POST',
      headers: { ...grpc, ...(client === null ? {} : { 'x-vercel-forwarded-for': client }), ...headers },
      body: new Uint8Array([0, 0, 0, 0, 3, 10, 1, 2]),
    }),
    { node: SEGMENT, service: NODE_SERVICE, method },
    { env: {} },
  );

describe('the client of a request', () => {
  const VERCEL = { VERCEL: '1' };

  it('is Vercel’s forwarded address first, then the real-ip header, then the first forwarded-for entry', () => {
    expect(clientOf(new Headers({ 'x-vercel-forwarded-for': '203.0.113.9' }), VERCEL)).toBe('203.0.113.9');
    expect(
      clientOf(
        new Headers({ 'x-vercel-forwarded-for': '203.0.113.9', 'x-forwarded-for': '198.51.100.1' }),
        VERCEL,
      ),
    ).toBe('203.0.113.9');
    expect(clientOf(new Headers({ 'x-real-ip': '198.51.100.2' }), VERCEL)).toBe('198.51.100.2');
    expect(clientOf(new Headers({ 'x-forwarded-for': '198.51.100.3, 10.0.0.1' }), VERCEL)).toBe(
      '198.51.100.3',
    );
  });

  it('shares one bucket among requests that carry no address, so leaving the header out is no way round the limit', () => {
    expect(clientOf(new Headers(), VERCEL)).toBe('unknown');
    expect(clientOf(new Headers({ 'x-forwarded-for': '' }), VERCEL)).toBe('unknown');
    expect(clientOf(new Headers({ 'x-forwarded-for': 'x'.repeat(200) }), VERCEL)).toBe('unknown');
    expect(clientOf(new Headers({ 'x-forwarded-for': 'not an address' }), VERCEL)).toBe('unknown');
  });

  it('believes the headers on Vercel only: anywhere else a visitor could set them, so everyone shares one bucket', () => {
    const spoofed = new Headers({ 'x-vercel-forwarded-for': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' });
    expect(clientOf(spoofed, {})).toBe('unknown');
    expect(clientOf(spoofed, { VERCEL: '0' })).toBe('unknown');
  });
});

describe('the token bucket', () => {
  it('lets a burst through, then refuses with the seconds to wait, then lets one more as the bucket refills', () => {
    let now = 1_000_000;
    const limiter = new RelayLimiter(5, 2, 100, () => now);
    for (let i = 0; i < 5; i += 1) expect(limiter.take('a').ok, `call ${i}`).toBe(true);
    const refused = limiter.take('a');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.retryAfterSeconds).toBe(1);
    now += 400; // 0.8 of a token: not yet
    expect(limiter.take('a').ok).toBe(false);
    now += 200; // 1.2 tokens
    expect(limiter.take('a').ok).toBe(true);
    expect(limiter.take('a').ok).toBe(false);
  });

  it('keeps one bucket per client', () => {
    const limiter = new RelayLimiter(2, 1, 100, () => 5);
    expect(limiter.take('a').ok).toBe(true);
    expect(limiter.take('a').ok).toBe(true);
    expect(limiter.take('a').ok).toBe(false);
    expect(limiter.take('b').ok).toBe(true);
  });

  it('never holds more than its maximum of clients, forgetting the idlest first', () => {
    const limiter = new RelayLimiter(3, 1, 4, () => 5);
    for (const c of ['a', 'b', 'c', 'd', 'e', 'f']) limiter.take(c);
    expect(limiter.size).toBe(4);
    // "a" was forgotten, so it starts with a full bucket again; "f" is still remembered
    limiter.take('f');
    limiter.take('f');
    expect(limiter.take('f').ok).toBe(false);
  });

  it('has a burst that covers one receipt’s replay and a rate that covers a person pressing replay again', () => {
    expect(RELAY_BURST).toBeGreaterThanOrEqual(60);
    expect(RELAY_REFILL_PER_SECOND).toBeGreaterThanOrEqual(2);
    expect(RELAY_REFILL_PER_SECOND).toBeLessThanOrEqual(10);
    expect(RELAY_MAX_CLIENTS).toBeGreaterThanOrEqual(1000);
  });
});

describe('the relay with a limiter', () => {
  const call = (
    limiter: RelayLimiter,
    fetchImpl: typeof fetch,
    client: string | null,
    method = 'GetBlockInfo',
  ) =>
    relay(
      new Request(`https://site.example/api/${SEGMENT}/${NODE_SERVICE}/${method}`, {
        method: 'POST',
        headers: { ...grpc, ...(client === null ? {} : { 'x-vercel-forwarded-for': client }) },
        body: new Uint8Array([0, 0, 0, 0, 3, 10, 1, 2]),
      }),
      { node: SEGMENT, service: NODE_SERVICE, method },
      { env: { VERCEL: '1' }, fetchImpl, limiter },
    );

  it('answers 429 with Retry-After once a client is over its burst, and does not contact the node for that call', async () => {
    const n = recordingNode();
    const limiter = new RelayLimiter(3, 1, 100, () => 7);
    for (let i = 0; i < 3; i += 1) expect((await call(limiter, n.fetchImpl, '203.0.113.5')).status).toBe(200);
    const over = await call(limiter, n.fetchImpl, '203.0.113.5');
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toMatch(/^[1-9][0-9]*$/);
    expect(over.headers.get('cache-control')).toBe('no-store');
    expect(await over.json()).toEqual({ error: 'refused', reason: 'rate_limited' });
    expect(n.calls()).toBe(3);
    // another visitor is not affected
    expect((await call(limiter, n.fetchImpl, '203.0.113.6')).status).toBe(200);
  });

  it('spends no token on a call that is refused for free (not on the list, another site, wrong type)', async () => {
    const n = recordingNode();
    const limiter = new RelayLimiter(1, 1, 100, () => 7);
    const notListed = await call(limiter, n.fetchImpl, 'c', 'GetFinalizedBlocks');
    expect(notListed.status).toBe(404);
    const crossSite = await relay(
      new Request(`https://site.example/api/${SEGMENT}/${NODE_SERVICE}/GetBlockInfo`, {
        method: 'POST',
        headers: { ...grpc, 'sec-fetch-site': 'cross-site', 'x-vercel-forwarded-for': 'c' },
        body: new Uint8Array([1]),
      }),
      { node: SEGMENT, service: NODE_SERVICE, method: 'GetBlockInfo' },
      { env: { VERCEL: '1' }, fetchImpl: n.fetchImpl, limiter },
    );
    expect(crossSite.status).toBe(403);
    expect(limiter.size).toBe(0);
    expect((await call(limiter, n.fetchImpl, 'c')).status).toBe(200);
  });

  it('puts every request in one shared bucket when it is not on Vercel, whatever address header it carries', async () => {
    const n = recordingNode();
    const limiter = new RelayLimiter(2, 1, 100, () => 7);
    const off = (client: string) =>
      relay(
        new Request(`https://site.example/api/${SEGMENT}/${NODE_SERVICE}/GetBlockInfo`, {
          method: 'POST',
          headers: { ...grpc, 'x-vercel-forwarded-for': client },
          body: new Uint8Array([1]),
        }),
        { node: SEGMENT, service: NODE_SERVICE, method: 'GetBlockInfo' },
        { env: {}, fetchImpl: n.fetchImpl, limiter },
      );
    expect((await off('203.0.113.1')).status).toBe(200);
    expect((await off('203.0.113.2')).status).toBe(200);
    expect((await off('203.0.113.3')).status).toBe(429);
  });

  it('puts the requests of clients with no address in one shared bucket', async () => {
    const n = recordingNode();
    const limiter = new RelayLimiter(2, 1, 100, () => 7);
    expect((await call(limiter, n.fetchImpl, null)).status).toBe(200);
    expect((await call(limiter, n.fetchImpl, null)).status).toBe(200);
    expect((await call(limiter, n.fetchImpl, null)).status).toBe(429);
  });

  it('without a limiter in the options does not limit (the route supplies it)', async () => {
    const n = recordingNode();
    for (let i = 0; i < 5; i += 1) expect((await request('203.0.113.7')).status).not.toBe(429);
    void n;
  });

  it('is wired into the route with the shared limiter', () => {
    const route = readFileSync(join(here, '../src/app/api/[node]/[service]/[method]/route.ts'), 'utf8');
    expect(route).toContain('limiter: sharedLimiter');
  });
});

describe('no allowed method is a stream', () => {
  it('every one of the 11 is a unary call in the SDK’s generated client (a stream would hold a function open)', () => {
    const require = createRequire(join(here, '../package.json'));
    const entry = require.resolve('@concordium/web-sdk');
    const marker = '@concordium/web-sdk';
    const root = entry.slice(0, entry.indexOf(marker) + marker.length);
    const client = readFileSync(join(root, 'lib/esm/grpc-api/v2/concordium/service.client.d.ts'), 'utf8');
    expect(RELAY_METHODS).toHaveLength(11);
    for (const method of RELAY_METHODS) {
      const camel = method.charAt(0).toLowerCase() + method.slice(1);
      const found = new RegExp(`^\\s+${camel}\\([^)]*\\): (\\w+)<`, 'm').exec(client);
      expect(found, `${method} is in the SDK's client`).not.toBeNull();
      expect(found?.[1], `${method} is not a stream`).toBe('UnaryCall');
    }
  });
});

describe('the page’s reader on a relay 429', () => {
  const BLOCK = { hash: 'ab'.repeat(32), height: '1', slotTime: 'x' };
  const reader = (finalizedBlock: () => Promise<unknown>): ChainReader =>
    ({
      genesisHash: () => Promise.resolve(TESTNET_GENESIS),
      finalizedBlock,
    }) as unknown as ChainReader;

  it('treats it as the node not answering, with a clear message, and not as a failure of its own kind', async () => {
    const direct = reader(() =>
      Promise.reject(new ChainReadError('invoke_failed', 'invoke_failed: Failed to fetch')),
    );
    for (const limited of [
      new ChainReadError('rate_limited', 'rate_limited: Too Many Requests'),
      new Error('RESOURCE_EXHAUSTED: Too Many Requests'),
      new Error('HTTP 429'),
    ]) {
      const relayed = reader(() => Promise.reject(limited));
      const both = assembleReader(true, (viaRelay) => (viaRelay ? relayed : direct));
      const error: unknown = await both.finalizedBlock().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ChainReadError);
      expect((error as ChainReadError).kind).toBe('network');
      expect((error as ChainReadError).message).toContain('relay is limiting requests');
      expect(RELAY_LIMITED_MESSAGE).toContain('Wait a minute');
    }
  });

  it('is shown to the visitor as a node that did not answer, not as a difference in the receipt', () => {
    const verdict = replayVerdict(
      [{ result: 'fail', detail: `could not read the node: ${RELAY_LIMITED_MESSAGE}` }],
      false,
    );
    expect(verdict.kind).toBe('unreadable');
  });

  it('leaves the public node’s own 429 alone: only the relay’s answer is turned into the relay’s message', async () => {
    const direct = reader(() =>
      Promise.reject(new ChainReadError('rate_limited', 'rate_limited: RESOURCE_EXHAUSTED')),
    );
    const relayed = reader(() => Promise.resolve(BLOCK));
    const both = assembleReader(true, (viaRelay) => (viaRelay ? relayed : direct));
    // the direct node limits; the failover moves on to the relay, which answers
    expect(((await both.finalizedBlock()) as typeof BLOCK).hash).toBe(BLOCK.hash);
  });
});
