import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChainReadError, type ChainReader } from '@allegedly-autonomous/core';
import { describe, expect, it } from 'vitest';
import { assembleReader, relayReadsOf } from '../src/lib/app/chain';
import { RELAY_NAME, TESTNET_GENESIS } from '../src/lib/app/config';
import {
  DEFAULT_NODE,
  MAX_RELAY_REQUEST_BYTES,
  MAX_RELAY_RESPONSE_BYTES,
  NODE_SERVICE,
  RELAY_METHODS,
  nodeTarget,
  relay,
  relaySegment,
  type RelayEnv,
} from '../src/lib/node-relay';

// The relay to the Concordium node: what it allows, what it passes on, what it never does. The node is a recording stand-in.
const ENV: RelayEnv = {};
const SEGMENT = relaySegment(20000);
const web = fileURLToPath(new URL('..', import.meta.url));

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: Uint8Array;
  redirect: RequestRedirect | undefined;
}

function node(
  answer: () => Response = () =>
    new Response(new Uint8Array([0, 0, 0, 0, 2, 8, 1]), {
      status: 200,
      headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': '0' },
    }),
) {
  const seen: Seen[] = [];
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: init?.body instanceof Uint8Array ? init.body : new Uint8Array(0),
      redirect: init?.redirect,
    });
    return Promise.resolve(answer());
  }) as typeof fetch;
  return { seen, fetchImpl };
}

const grpc = { 'content-type': 'application/grpc-web+proto' };
const call = (
  params: { node: string; service: string; method: string },
  init: { method?: string; headers?: Record<string, string>; body?: BodyInit } = {},
  env: RelayEnv = ENV,
  fetchImpl?: typeof fetch,
  timeoutMs?: number,
) =>
  relay(
    new Request(`https://site.example/api/${params.node}/${params.service}/${params.method}`, {
      method: init.method ?? 'POST',
      headers: init.headers ?? grpc,
      ...(init.body !== undefined ? { body: init.body } : {}),
    }),
    params,
    { env, ...(fetchImpl ? { fetchImpl } : {}), ...(timeoutMs ? { timeoutMs } : {}) },
  );
const ok = (method: string) => ({ node: SEGMENT, service: NODE_SERVICE, method });
const message = new Uint8Array([0, 0, 0, 0, 3, 10, 1, 2]);

describe('the allow-list', () => {
  it('is exactly the methods the app’s readers call: the core reader’s calls and the nonce and dry run', () => {
    expect(RELAY_METHODS).toHaveLength(11);
    // every SDK call of the core's reader and of the page maps to a method on the list, and nothing unmapped is called
    const toGrpc: Record<string, string> = {
      getAccountInfo: 'GetAccountInfo',
      getBlockChainParameters: 'GetBlockChainParameters',
      getBlockInfo: 'GetBlockInfo',
      getBlockItemStatus: 'GetBlockItemStatus',
      getConsensusStatus: 'GetConsensusInfo',
      getCryptographicParameters: 'GetCryptographicParameters',
      getEmbeddedSchema: 'GetModuleSource',
      getInstanceInfo: 'GetInstanceInfo',
      getTokenInfo: 'GetTokenInfo',
      invokeContract: 'InvokeInstance',
      getNextAccountNonce: 'GetNextAccountSequenceNumber',
    };
    const sources = [
      readFileSync(join(web, '../../packages/core/src/chain/grpc-web-reader.ts'), 'utf8'),
      readFileSync(join(web, 'src/lib/app/chain.ts'), 'utf8'),
    ].join('\n');
    const used = [...new Set([...sources.matchAll(/client\.([a-zA-Z]+)\(/g)].map((m) => m[1]!))];
    expect(used.length).toBeGreaterThan(8);
    for (const name of used) {
      expect(
        toGrpc[name],
        `the reader calls client.${name}(): add its gRPC method to the relay's list`,
      ).toBeDefined();
      expect(RELAY_METHODS, name).toContain(toGrpc[name]);
    }
    // and the list holds nothing the app does not use
    for (const method of RELAY_METHODS) expect(Object.values(toGrpc), method).toContain(method);
  });

  it('forwards each listed method to the same method of the configured node, as a POST', async () => {
    for (const method of RELAY_METHODS) {
      const n = node();
      const r = await call(ok(method), { body: message }, ENV, n.fetchImpl);
      expect(r.status, method).toBe(200);
      expect(n.seen).toHaveLength(1);
      expect(n.seen[0]!.url).toBe(`https://grpc.testnet.concordium.com:20000/${NODE_SERVICE}/${method}`);
      expect(n.seen[0]!.method).toBe('POST');
    }
  });

  it('answers 404 for everything else and never contacts the node', async () => {
    const refused: [string, { node: string; service: string; method: string }, string?][] = [
      ['an unlisted method', { ...ok('GetAccountList') }],
      ['a streaming method', { ...ok('GetFinalizedBlocks') }],
      ['a write', { ...ok('SendBlockItem') }],
      ['another service', { node: SEGMENT, service: 'concordium.v2.Other', method: 'GetBlockInfo' }],
      ['the health service', { node: SEGMENT, service: 'grpc.health.v1.Health', method: 'Check' }],
      ['another relay name', { node: 'other-relay:20000', service: NODE_SERVICE, method: 'GetBlockInfo' }],
      ['another port', { node: `${RELAY_NAME}:443`, service: NODE_SERVICE, method: 'GetBlockInfo' }],
      ['no port', { node: RELAY_NAME, service: NODE_SERVICE, method: 'GetBlockInfo' }],
      [
        'a host in the segment',
        { node: 'evil.example:20000', service: NODE_SERVICE, method: 'GetBlockInfo' },
      ],
      ['a traversal', { node: SEGMENT, service: '..', method: 'GetBlockInfo' }],
      ['a method with a path', { node: SEGMENT, service: NODE_SERVICE, method: '../GetBlockInfo' }],
      ['a lower-case method', { node: SEGMENT, service: NODE_SERVICE, method: 'getblockinfo' }],
      ['GET', { ...ok('GetBlockInfo') }, 'GET'],
      ['PUT', { ...ok('GetBlockInfo') }, 'PUT'],
    ];
    for (const [label, params, method] of refused) {
      const n = node();
      const r = await call(
        params,
        { method: method ?? 'POST', ...(method === 'GET' ? {} : { body: message }) },
        ENV,
        n.fetchImpl,
      );
      expect(r.status, label).toBe(404);
      expect(await r.json(), label).toEqual({ error: 'refused', reason: 'not_found' });
      expect(n.seen, label).toHaveLength(0);
    }
  });
});

describe('the node it talks to', () => {
  it('is the public testnet node unless AA_CCD_NODE_URL names another https node, never a host from the request', async () => {
    expect(nodeTarget({})).toEqual({ ...DEFAULT_NODE });
    expect(nodeTarget({ AA_CCD_NODE_URL: 'https://node.example:20001' })).toEqual({
      baseUrl: 'https://node.example',
      port: 20001,
    });
    expect(nodeTarget({ AA_CCD_NODE_URL: 'https://node.example' })).toEqual({
      baseUrl: 'https://node.example',
      port: 20000,
    });
    for (const bad of [
      'http://node.example:20000',
      'not a url',
      'https://user:pw@node.example',
      'https://node.example/path',
    ])
      expect(nodeTarget({ AA_CCD_NODE_URL: bad }), bad).toBeNull();
    const n = node();
    await call(
      { node: relaySegment(20001), service: NODE_SERVICE, method: 'GetBlockInfo' },
      { body: message },
      { AA_CCD_NODE_URL: 'https://node.example:20001' },
      n.fetchImpl,
    );
    expect(n.seen[0]!.url).toBe(`https://node.example:20001/${NODE_SERVICE}/GetBlockInfo`);
    // the segment must carry the configured port: the default port's name is a 404 for a node on another
    const other = node();
    expect(
      (
        await call(
          ok('GetBlockInfo'),
          { body: message },
          { AA_CCD_NODE_URL: 'https://node.example:20001' },
          other.fetchImpl,
        )
      ).status,
    ).toBe(404);
    expect(other.seen).toHaveLength(0);
  });

  it('is "not configured" (503) when the variable is set to something unusable', async () => {
    const n = node();
    const r = await call(
      ok('GetBlockInfo'),
      { body: message },
      { AA_CCD_NODE_URL: 'http://insecure.example' },
      n.fetchImpl,
    );
    expect(r.status).toBe(503);
    expect(n.seen).toHaveLength(0);
  });

  it('the page and the route agree on the path the SDK builds: <base>:<port>/<service>/<method>', () => {
    // the SDK's web client joins "<address>:<port>" and then "/<service>/<method>"
    const url = `https://site.example/api/${RELAY_NAME}:20000/${NODE_SERVICE}/GetBlockInfo`;
    const [, node_, service, method] = /\/api\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(url) ?? [];
    expect(`${RELAY_NAME}:20000`).toBe(relaySegment(20000));
    expect({ node: node_, service, method }).toEqual({
      node: relaySegment(20000),
      service: NODE_SERVICE,
      method: 'GetBlockInfo',
    });
  });
});

describe('what comes in', () => {
  it('refuses a request from another site, and allows this site’s own and one with no such header', async () => {
    for (const [site, status] of [
      ['cross-site', 403],
      ['same-site', 403],
      ['same-origin', 200],
      ['none', 403],
    ] as const) {
      const n = node();
      const r = await call(
        ok('GetBlockInfo'),
        { headers: { ...grpc, 'sec-fetch-site': site }, body: message },
        ENV,
        n.fetchImpl,
      );
      expect(r.status, site).toBe(status);
      expect(n.seen.length, site).toBe(status === 200 ? 1 : 0);
    }
    const bare = node();
    expect((await call(ok('GetBlockInfo'), { body: message }, ENV, bare.fetchImpl)).status).toBe(200);
  });

  it('accepts only grpc-web content types', async () => {
    for (const [type, status] of [
      ['application/grpc-web+proto', 200],
      ['application/grpc-web+proto; charset=utf-8', 200],
      ['application/grpc-web-text', 200],
      ['application/json', 415],
      ['text/plain', 415],
      ['', 415],
    ] as const) {
      const n = node();
      const r = await call(
        ok('GetBlockInfo'),
        { headers: type === '' ? {} : { 'content-type': type }, body: message },
        ENV,
        n.fetchImpl,
      );
      expect(r.status, type).toBe(status);
    }
  });

  it('caps the body at 32 KB, by its declared length and by what it really holds', async () => {
    const n = node();
    const big = new Uint8Array(MAX_RELAY_REQUEST_BYTES + 1);
    const r = await call(ok('InvokeInstance'), { body: big }, ENV, n.fetchImpl);
    expect(r.status).toBe(413);
    expect(await r.json()).toEqual({ error: 'refused', reason: 'body_too_large' });
    expect(n.seen).toHaveLength(0);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(100));
        controller.enqueue(new Uint8Array(MAX_RELAY_REQUEST_BYTES));
        controller.close();
      },
    });
    const lying = await relay(
      new Request('https://site.example/api/x', {
        method: 'POST',
        headers: grpc,
        body: stream,
        duplex: 'half',
      } as RequestInit),
      ok('InvokeInstance'),
      { env: ENV, fetchImpl: n.fetchImpl },
    );
    expect(lying.status).toBe(413);
    expect(n.seen).toHaveLength(0);
    // exactly the cap is accepted
    const edge = node();
    expect(
      (
        await call(
          ok('InvokeInstance'),
          { body: new Uint8Array(MAX_RELAY_REQUEST_BYTES) },
          ENV,
          edge.fetchImpl,
        )
      ).status,
    ).toBe(200);
    expect(edge.seen[0]!.body).toHaveLength(MAX_RELAY_REQUEST_BYTES);
  });
});

describe('what goes to the node and what comes back', () => {
  it('passes the body unchanged and only the content type and the grpc-web marker: no cookie, no authorization, nothing else', async () => {
    const n = node();
    await call(
      ok('GetBlockInfo'),
      {
        headers: {
          ...grpc,
          cookie: 'session=abc',
          authorization: 'Bearer x',
          origin: 'https://site.example',
          referer: 'https://site.example/app',
          'user-agent': 'x',
          'x-aa-proxy': 'no',
          'x-custom': '1',
        },
        body: message,
      },
      ENV,
      n.fetchImpl,
    );
    expect([...n.seen[0]!.headers.keys()].sort()).toEqual(['accept', 'content-type', 'x-grpc-web']);
    expect(Array.from(n.seen[0]!.body)).toEqual(Array.from(message));
    expect(n.seen[0]!.redirect).toBe('error');
  });

  it('returns the node’s body and its grpc status, and drops its cookies and every other header', async () => {
    const answer = new Uint8Array([0, 0, 0, 0, 4, 1, 2, 3, 4]);
    const n = node(
      () =>
        new Response(answer, {
          status: 200,
          headers: {
            'content-type': 'application/grpc-web+proto',
            'grpc-status': '5',
            'grpc-message': 'not found',
            'set-cookie': 'a=b',
            server: 'node',
            'access-control-allow-origin': '*',
            'x-powered-by': 'x',
          },
        }),
    );
    const r = await call(ok('GetBlockInfo'), { body: message }, ENV, n.fetchImpl);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(answer);
    expect(r.headers.get('grpc-status')).toBe('5');
    expect(r.headers.get('grpc-message')).toBe('not found');
    expect(r.headers.get('cache-control')).toBe('no-store');
    for (const name of ['set-cookie', 'server', 'access-control-allow-origin', 'x-powered-by'])
      expect(r.headers.has(name), name).toBe(false);
  });

  it('answers 504 on a timeout, 502 when the node cannot be reached, and 502 for an answer over the cap', async () => {
    const timing = (() =>
      Promise.reject(
        Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
      )) as unknown as typeof fetch;
    const t = await call(ok('GetBlockInfo'), { body: message }, ENV, timing, 50);
    expect(t.status).toBe(504);
    expect(await t.json()).toEqual({ error: 'refused', reason: 'node_timeout' });
    const down = (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    const d = await call(ok('GetBlockInfo'), { body: message }, ENV, down);
    expect(d.status).toBe(502);
    expect(await d.json()).toEqual({ error: 'refused', reason: 'node_unreachable' });
    const huge = node(
      () => new Response('x', { headers: { 'content-length': String(MAX_RELAY_RESPONSE_BYTES + 1) } }),
    );
    expect((await call(ok('GetModuleSource'), { body: message }, ENV, huge.fetchImpl)).status).toBe(502);
  });
});

describe('the route file and the secret-free configuration', () => {
  const route = readFileSync(join(web, 'src/app/api/[node]/[service]/[method]/route.ts'), 'utf8');
  it('runs on the server on every call and defines only POST', () => {
    expect(route).toContain("runtime = 'nodejs'");
    expect(route).toContain("dynamic = 'force-dynamic'");
    expect(route).toMatch(/export async function POST/);
    expect(route).not.toMatch(/export async function (GET|PUT|PATCH|DELETE|HEAD|OPTIONS)/);
    expect(route).not.toContain("'use client'");
  });

  it('reads one optional variable, AA_CCD_NODE_URL, in one file, never under a NEXT_PUBLIC name', () => {
    const relaySource = readFileSync(join(web, 'src/lib/node-relay.ts'), 'utf8');
    expect(relaySource).toContain('AA_CCD_NODE_URL');
    expect(readFileSync(join(web, 'next.config.ts'), 'utf8')).not.toContain('AA_CCD_NODE_URL');
    expect(readFileSync(join(web, 'src/lib/app/chain.ts'), 'utf8')).not.toContain('AA_CCD_NODE_URL');
  });
});

// ---- the fallback: the public node first, the relay when a read fails the way a browser says it did ----

const BLOCK = { hash: 'ab'.repeat(32), height: '1', slotTime: 'x' };

function fakeReader(
  over: Partial<Record<string, () => Promise<unknown>>> = {},
  genesis = TESTNET_GENESIS,
): ChainReader & { calls: string[] } {
  const calls: string[] = [];
  const reader = {
    calls,
    genesisHash: () => (calls.push('genesisHash'), Promise.resolve(genesis)),
    finalizedBlock: () => (
      calls.push('finalizedBlock'),
      over['finalizedBlock'] ? over['finalizedBlock']() : Promise.resolve(BLOCK)
    ),
    moduleRefAt: () => (
      calls.push('moduleRefAt'),
      over['moduleRefAt'] ? over['moduleRefAt']() : Promise.resolve('cd'.repeat(32))
    ),
  };
  return reader as unknown as ChainReader & { calls: string[] };
}

const browserFailure =
  (text = 'Failed to fetch') =>
  () =>
    Promise.reject(new ChainReadError('invoke_failed', `invoke_failed: ${text}`));

describe('the fallback to the relay', () => {
  it('reads the public node first and does not touch the relay when it answers', async () => {
    const direct = fakeReader();
    const relayed = fakeReader();
    const reader = assembleReader(true, (viaRelay) => (viaRelay ? relayed : direct));
    expect((await reader.finalizedBlock()).hash).toBe(BLOCK.hash);
    expect(relayed.calls).toEqual([]);
    expect(relayReadsOf(reader)).toBe(0);
  });

  it('falls back to the relay when a read fails with a browser’s fetch failure, and counts the reads it answered', async () => {
    for (const text of [
      'Failed to fetch',
      'Load failed',
      'NetworkError when attempting to fetch resource.',
    ]) {
      const direct = fakeReader({ finalizedBlock: browserFailure(text) });
      const relayed = fakeReader();
      const reader = assembleReader(true, (viaRelay) => (viaRelay ? relayed : direct));
      expect((await reader.finalizedBlock()).hash, text).toBe(BLOCK.hash);
      expect(relayed.calls, text).toContain('finalizedBlock');
      expect(relayReadsOf(reader), text).toBeGreaterThan(0);
    }
  });

  it('does not fall back for an answer that is a real rejection (another node would say the same)', async () => {
    const direct = fakeReader({
      moduleRefAt: () =>
        Promise.reject(new ChainReadError('invoke_failed', 'invoke_failed: contract rejected the call')),
    });
    const relayed = fakeReader();
    const reader = assembleReader(true, (viaRelay) => (viaRelay ? relayed : direct));
    await expect(
      reader.moduleRefAt({ index: '1', subindex: '0' } as never, BLOCK.hash),
    ).rejects.toMatchObject({ kind: 'invoke_failed' });
    expect(relayed.calls).not.toContain('moduleRefAt');
    expect(relayReadsOf(reader)).toBe(0);
  });

  it('refuses a relay that reports another chain: the testnet genesis is pinned from configuration', async () => {
    const direct = fakeReader({ finalizedBlock: browserFailure() });
    const wrongChain = fakeReader({}, 'ff'.repeat(32));
    const reader = assembleReader(true, (viaRelay) => (viaRelay ? wrongChain : direct));
    await expect(reader.finalizedBlock()).rejects.toBeDefined();
    expect(wrongChain.calls).not.toContain('finalizedBlock');
    expect(relayReadsOf(reader)).toBe(0);
  });

  it('with no relay (outside a browser) it uses the public node alone', async () => {
    const direct = fakeReader({ finalizedBlock: browserFailure() });
    const reader = assembleReader(false, () => direct);
    await expect(reader.finalizedBlock()).rejects.toBeDefined();
    expect(reader.endpoints?.length ?? 1).toBe(1);
  });

  it('fails with the failure of the last node when both fail, so the page can say the node is unreachable', async () => {
    const direct = fakeReader({ finalizedBlock: browserFailure() });
    const relayed = fakeReader({
      finalizedBlock: () =>
        Promise.reject(new ChainReadError('network', 'the relay could not reach the node')),
    });
    const reader = assembleReader(true, (viaRelay) => (viaRelay ? relayed : direct));
    await expect(reader.finalizedBlock()).rejects.toMatchObject({ kind: 'network' });
    expect(relayReadsOf(reader)).toBe(0);
  });
});
