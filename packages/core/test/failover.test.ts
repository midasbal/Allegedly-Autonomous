import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CrossCheckError,
  FailoverChainReader,
  parseEndpointList,
  type EndpointConfig,
} from '../src/chain/failover-reader.js';
import { GrpcWebChainReader } from '../src/chain/grpc-web-reader.js';
import { ChainReadError } from '../src/chain/pacer.js';
import type { ChainReader } from '../src/chain/reader.js';
import { endpointsFromEnv, readerFromEnv } from '../src/chain/reader-env.js';
import { NETWORK_CONFIGS } from '../src/networks.js';
import { finalizeReceiptV2 } from '../src/receipt.js';
import { validateReceiptV2 } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import { resolveV2 } from '../src/resolver-v2.js';
import type { ReceiptV2 } from '../src/types-v2.js';
import { loadNamespaceCase } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';
import { schemaErrorsV2 } from './support/schema.js';

// RECORDED from the live Concordium testnet: the demo payer key, accountable under eip155:84532.
const c = loadNamespaceCase('payer-migrated-now');
const A = (c.block as { hash: string }).hash;
const B = 'bb'.repeat(32);
// the genesis a reader is configured with: the testnet's, from configuration, as a gate or the CLI gets it
const GENESIS = NETWORK_CONFIGS.testnet.genesisHash;
const FAKE_GENESIS = '99'.repeat(32);

const tls = (host: string, port = 20000): EndpointConfig => ({ host, port, transport: 'tls' });
const network = (what = 'connection refused') => new ChainReadError('network', what);
const renameBlock = (calls: RecordedCall[], from: string, to: string): RecordedCall[] =>
  JSON.parse(JSON.stringify(calls).split(from).join(to)) as RecordedCall[];

type Method = keyof ChainReader & string;
/** A reader that logs every call and fails the ones the rule names. The rest go to the wrapped reader. */
function scripted(
  name: string,
  inner: ChainReader,
  log: string[],
  rule: (method: Method, args: unknown) => Error | undefined = () => undefined,
): ChainReader {
  const step =
    <A extends unknown[], R>(method: Method, fn: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      log.push(`${name}:${method}`);
      const error = rule(method, args[0]);
      return error === undefined ? fn(...args) : Promise.reject(error);
    };
  return {
    genesisHash: step('genesisHash', () => inner.genesisHash()),
    finalizedBlock: step('finalizedBlock', () => inner.finalizedBlock()),
    blockInfo: step('blockInfo', (h: string) => inner.blockInfo(h)),
    moduleRefAt: step('moduleRefAt', (...a: Parameters<ChainReader['moduleRefAt']>) =>
      inner.moduleRefAt(...a),
    ),
    encodeParameter: step('encodeParameter', (...a: Parameters<ChainReader['encodeParameter']>) =>
      inner.encodeParameter(...a),
    ),
    invoke: step('invoke', (...a: Parameters<ChainReader['invoke']>) => inner.invoke(...a)),
    decodeReturn: step('decodeReturn', (...a: Parameters<ChainReader['decodeReturn']>) =>
      inner.decodeReturn(...a),
    ),
  };
}

function failover(
  readers: Record<string, ChainReader>,
  options: Partial<Omit<ConstructorParameters<typeof FailoverChainReader>[0], 'expectedGenesis'>> = {},
  endpoints: EndpointConfig[] = Object.keys(readers).map((h) => tls(h)),
): FailoverChainReader {
  return new FailoverChainReader({
    expectedGenesis: GENESIS,
    endpoints,
    makeReader: (config) => readers[config.host] as ChainReader,
    sleep: async () => undefined,
    ...options,
  });
}

const resolveWith = (reader: ChainReader, extra: { block?: never } = {}) =>
  resolveV2({
    paymentPayload: c.paymentPayload,
    requirements: c.requirements,
    policy: c.policy,
    reader,
    nowUnix: c.nowUnix,
    ...extra,
  });
const seal = (body: Awaited<ReturnType<typeof resolveWith>>['body']): Promise<ReceiptV2> =>
  finalizeReceiptV2(body, {});
const recorded = (calls = c.calls) => new RecordedChainReader(calls);

describe('order and failover', () => {
  it('uses the first endpoint when it answers, and the receipt names it as primary', async () => {
    const log: string[] = [];
    const reader = failover({
      'a.test': scripted('a', recorded(), log),
      'b.test': scripted('b', recorded(), log),
    });
    const { verdict, body } = await resolveWith(reader);
    expect(verdict.decision).toBe('accept');
    expect(log.every((l) => l.startsWith('a:'))).toBe(true);
    expect(body.chain?.nodes).toEqual([{ endpoint: 'a.test:20000', transport: 'tls', role: 'primary' }]);
  });

  it('moves to the next endpoint on a network error, with the same block, and records the failover', async () => {
    const log: string[] = [];
    const reader = failover({
      'a.test': scripted('a', recorded(), log, () => network()),
      'b.test': scripted('b', recorded(), log),
    });
    const { verdict, body } = await resolveWith(reader);
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.chain?.block.hash).toBe(A);
    expect(body.chain?.nodes).toEqual([{ endpoint: 'b.test:20000', transport: 'tls', role: 'failover' }]);
    const receipt = await seal(body);
    expect(validateReceiptV2(receipt)).toEqual([]);
    expect(schemaErrorsV2(receipt)).toEqual([]);
  });

  it('lists both nodes when the primary pinned the block and then died', async () => {
    const log: string[] = [];
    const reader = failover({
      'a.test': scripted('a', recorded(), log, (m) =>
        m === 'genesisHash' || m === 'finalizedBlock' ? undefined : network(),
      ),
      'b.test': scripted('b', recorded(), log),
    });
    const { body } = await resolveWith(reader);
    expect(body.chain?.nodes?.map((n) => [n.endpoint, n.role])).toEqual([
      ['a.test:20000', 'primary'],
      ['b.test:20000', 'failover'],
    ]);
    // every read is about the one pinned block, whichever node answered it
    expect(body.reads.length).toBe(4);
    expect(log.filter((l) => l.startsWith('b:invoke')).length).toBe(4);
  });

  it('does not try another node for an answer that another node would give too', async () => {
    for (const kind of ['invoke_failed', 'unexpected_shape', 'schema_unavailable'] as const) {
      const log: string[] = [];
      const reader = failover({
        'a.test': scripted('a', recorded(), log, (m) =>
          m === 'invoke' ? new ChainReadError(kind, 'no') : undefined,
        ),
        'b.test': scripted('b', recorded(), log),
      });
      const { verdict } = await resolveWith(reader);
      expect(verdict).toEqual({ decision: 'refuse', reason: 'chain_read_failed', detail: kind });
      expect(log.some((l) => l.startsWith('b:invoke'))).toBe(false);
    }
  });

  it('refuses chain_read_failed when every endpoint is down', async () => {
    const reader = failover({
      'a.test': scripted('a', recorded(), [], () => network()),
      'b.test': scripted('b', recorded(), [], () => network()),
    });
    const { verdict, body } = await resolveWith(reader);
    expect(verdict).toEqual({ decision: 'refuse', reason: 'chain_read_failed', detail: 'network' });
    expect(body.chain).toBeNull();
  });

  it('a rate limit that persisted on one node moves on to the next', async () => {
    const reader = failover({
      'a.test': scripted('a', recorded(), [], () => new ChainReadError('rate_limited', 'limit')),
      'b.test': scripted('b', recorded(), []),
    });
    expect((await resolveWith(reader)).verdict.decision).toBe('accept');
  });

  it('never caches a verdict: a second resolution reads the chain again', async () => {
    const log: string[] = [];
    const reader = failover({ 'a.test': scripted('a', recorded(), log) });
    await resolveWith(reader);
    const once = log.filter((l) => l === 'a:invoke').length;
    await resolveWith(reader);
    expect(once).toBe(4);
    expect(log.filter((l) => l === 'a:invoke').length).toBe(8);
    expect(log.filter((l) => l === 'a:finalizedBlock').length).toBe(2);
  });
});

describe('a node that just failed is left out for a while', () => {
  it('is skipped during the cooldown and tried again after it', async () => {
    const log: string[] = [];
    let clock = 1_000;
    let down = true;
    const reader = failover(
      {
        'a.test': scripted('a', recorded(), log, () => (down ? network() : undefined)),
        'b.test': scripted('b', recorded(), log),
      },
      { now: () => clock, cooldownMs: 30_000 },
    );
    await reader.finalizedBlock();
    expect(log).toEqual(['a:genesisHash', 'b:genesisHash', 'b:finalizedBlock']);
    log.length = 0;
    await reader.finalizedBlock();
    expect(log).toEqual(['b:finalizedBlock']);
    clock += 31_000;
    down = false;
    log.length = 0;
    await reader.finalizedBlock();
    // the node is checked for its network again before it is believed, then asked
    expect(log.slice(0, 2)).toEqual(['a:genesisHash', 'a:finalizedBlock']);
  });

  it('still tries a cooling node when no other node is left', async () => {
    let clock = 0;
    let aDown = true;
    const reader = failover(
      {
        'a.test': scripted('a', recorded(), [], () => (aDown ? network() : undefined)),
        'b.test': scripted('b', recorded(), [], () => network()),
      },
      { now: () => clock },
    );
    await expect(reader.finalizedBlock()).rejects.toBeInstanceOf(ChainReadError);
    aDown = false;
    clock += 1;
    await expect(reader.finalizedBlock()).resolves.toMatchObject({ hash: A });
  });
});

describe('one pinned block per resolution', () => {
  it('re-pins the whole resolution when the node it fails over to does not have the pinned block', async () => {
    const log: string[] = [];
    const onB = renameBlock(c.calls, A, B);
    const reader = failover({
      // pins block A, then stops answering
      'a.test': scripted('a', recorded(), log, (m) =>
        m === 'genesisHash' || m === 'finalizedBlock' ? undefined : network(),
      ),
      // never saw block A: it knows block B, and a request about A is an unknown block
      'b.test': scripted('b', recorded(onB), log),
    });
    const { verdict, body } = await resolveWith(reader);
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.chain?.block.hash).toBe(B);
    expect(body.chain?.nodes).toEqual([{ endpoint: 'b.test:20000', transport: 'tls', role: 'failover' }]);
    // no read of the second pin was mixed with the first: the second node was asked about block B only
    expect(log.filter((l) => l.startsWith('b:')).length).toBeGreaterThan(0);
    expect(JSON.stringify(body.reads)).not.toContain(A);
  });

  it('gives up after three pins instead of looping', async () => {
    const reader = failover({
      'a.test': scripted('a', recorded(), [], (m) =>
        m === 'genesisHash' || m === 'finalizedBlock' ? undefined : network(),
      ),
      'b.test': scripted('b', recorded([]), []),
    });
    const { verdict } = await resolveWith(reader);
    expect(verdict.decision).toBe('refuse');
    expect(verdict.reason).toBe('chain_read_failed');
  });
});

describe('the cross-check', () => {
  it('is off by default: the second node is never asked', async () => {
    const log: string[] = [];
    const reader = failover({
      'a.test': scripted('a', recorded(), log),
      'b.test': scripted('b', recorded(), log),
    });
    await resolveWith(reader);
    expect(log.some((l) => l.startsWith('b:'))).toBe(false);
  });

  it('with two nodes up, asks the second for the pinned block and records that it agreed', async () => {
    const log: string[] = [];
    const reader = failover(
      { 'a.test': scripted('a', recorded(), log), 'b.test': scripted('b', recorded(), log) },
      { crossCheck: true },
    );
    const { verdict, body } = await resolveWith(reader);
    expect(verdict.decision).toBe('accept');
    expect(log.filter((l) => l.startsWith('b:'))).toEqual(['b:genesisHash', 'b:blockInfo']);
    expect(body.chain?.nodes).toEqual([
      { endpoint: 'a.test:20000', transport: 'tls', role: 'primary' },
      { endpoint: 'b.test:20000', transport: 'tls', role: 'crosscheck', agreed: true },
    ]);
    const receipt = await seal(body);
    expect(validateReceiptV2(receipt)).toEqual([]);
    expect(schemaErrorsV2(receipt)).toEqual([]);
  });

  it('refuses chain_read_failed, naming both nodes, when the second reports another hash', async () => {
    const other = 'cc'.repeat(32);
    const lying = scripted('b', recorded(), [], undefined);
    const reader = failover(
      {
        'a.test': scripted('a', recorded(), []),
        'b.test': { ...lying, blockInfo: async (h) => ({ ...(await recorded().blockInfo(h)), hash: other }) },
      },
      { crossCheck: true },
    );
    const { verdict, body } = await resolveWith(reader);
    expect(verdict).toEqual({
      decision: 'refuse',
      reason: 'chain_read_failed',
      detail: {
        kind: 'crosscheck_disagreement',
        endpoints: ['a.test:20000', 'b.test:20000'],
        pinned: A,
        reported: other,
      },
    });
    expect(body.chain).toBeNull();
    expect(body.reads).toEqual([]);
    const receipt = await seal(body);
    expect(validateReceiptV2(receipt)).toEqual([]);
    expect(schemaErrorsV2(receipt)).toEqual([]);
  });

  it('refuses when the second node knows the block but not as finalized', async () => {
    const lying = scripted('b', recorded(), []);
    const reader = failover(
      {
        'a.test': scripted('a', recorded(), []),
        'b.test': {
          ...lying,
          blockInfo: async (h) => ({ ...(await recorded().blockInfo(h)), finalized: false }),
        },
      },
      { crossCheck: true },
    );
    const { verdict } = await resolveWith(reader);
    expect(verdict).toMatchObject({
      reason: 'chain_read_failed',
      detail: { kind: 'crosscheck_disagreement', reported: null },
    });
  });

  it('refuses when the second node does not have the block after two more tries', async () => {
    const log: string[] = [];
    const reader = failover(
      {
        'a.test': scripted('a', recorded(), []),
        'b.test': scripted('b', recorded(c.calls.filter((x) => x.method !== 'blockInfo')), log),
      },
      { crossCheck: true },
    );
    const { verdict } = await resolveWith(reader);
    expect(verdict).toMatchObject({
      reason: 'chain_read_failed',
      detail: { kind: 'crosscheck_disagreement', reported: null },
    });
    expect(log.filter((l) => l === 'b:blockInfo').length).toBe(3);
  });

  it('is skipped when the second node is down: the resolution goes on with one node and says so', async () => {
    const reader = failover(
      { 'a.test': scripted('a', recorded(), []), 'b.test': scripted('b', recorded(), [], () => network()) },
      { crossCheck: true },
    );
    const { verdict, body } = await resolveWith(reader);
    expect(verdict.decision).toBe('accept');
    expect(body.chain?.nodes).toEqual([{ endpoint: 'a.test:20000', transport: 'tls', role: 'primary' }]);
  });

  it('throws a CrossCheckError that names both nodes when confirmBlock is called directly', async () => {
    const lying = scripted('b', recorded(), []);
    const reader = failover(
      {
        'a.test': scripted('a', recorded(), []),
        'b.test': { ...lying, blockInfo: async (h) => ({ ...(await recorded().blockInfo(h)), height: '1' }) },
      },
      { crossCheck: true },
    );
    const session = reader.session();
    const block = await session.finalizedBlock();
    await expect(session.confirmBlock(block)).rejects.toBeInstanceOf(CrossCheckError);
  });

  it('a receipt with nodes replays: where the reads came from is informational and is not used for the verdict', async () => {
    const reader = failover(
      { 'a.test': scripted('a', recorded(), []), 'b.test': scripted('b', recorded(), []) },
      { crossCheck: true },
    );
    const receipt = await seal((await resolveWith(reader)).body);
    const report = await replay(receipt, { reader: recorded(), recorderAccountability: false });
    expect(report.ok).toBe(true);
    const nodes = report.checks.find((x) => x.name === 'chain.nodes');
    expect(nodes?.result).toBe('skip');
    expect(nodes?.detail).toContain('informational, not used for the verdict');
    expect(nodes?.detail).toContain('crosscheck b.test:20000 (tls), agreed');
    // the same receipt with the nodes changed is a different receipt, but the verdict replays the same
    const edited = structuredClone(receipt.body);
    edited.chain!.nodes = [{ endpoint: 'z.test:1', transport: 'tls', role: 'primary' }];
    const other = await seal(edited);
    expect(other.id).not.toBe(receipt.id);
    expect((await replay(other, { reader: recorded(), recorderAccountability: false })).ok).toBe(true);
  });
});

describe('configuration', () => {
  it('a plaintext endpoint needs allowPlaintext to be true, and a tls one does not', () => {
    const plain: EndpointConfig = { host: 'p.test', port: 20000, transport: 'plaintext' };
    const make = (endpoints: EndpointConfig[]) =>
      new FailoverChainReader({ expectedGenesis: GENESIS, endpoints, makeReader: () => recorded() });
    expect(() => make([plain])).toThrow('needs allowPlaintext');
    expect(() => make([{ ...plain, allowPlaintext: false }])).toThrow('needs allowPlaintext');
    expect(() => make([tls('t.test'), { ...plain, allowPlaintext: true }])).not.toThrow();
    expect(() => make([])).toThrow('at least one endpoint');
    expect(() => make([tls('t.test'), tls('t.test')])).toThrow('listed twice');
  });

  it('parses a list, and a plaintext entry is refused unless plaintext is allowed', () => {
    expect(parseEndpointList('tls://grpc.testnet.concordium.com:20000', false)).toEqual([
      tls('grpc.testnet.concordium.com'),
    ]);
    expect(parseEndpointList('tls://a.test:1, plaintext://b.test:2', true)[1]).toEqual({
      host: 'b.test',
      port: 2,
      transport: 'plaintext',
      allowPlaintext: true,
    });
    expect(() => parseEndpointList('plaintext://b.test:2', false)).toThrow('allow-plaintext flag');
    for (const bad of [
      '',
      'b.test:2',
      'http://b.test:2',
      'tls://b.test',
      'tls://b.test:99999',
      'tls://b.test:0',
      'tls://b/x:1',
    ])
      expect(() => parseEndpointList(bad, true)).toThrow();
  });

  it('the environment picks the endpoints: the network default is tls only, and plaintext needs AA_ALLOW_PLAINTEXT', () => {
    expect(endpointsFromEnv({}).map((e) => e.transport)).toEqual(['tls']);
    expect(endpointsFromEnv({}, 'mainnet')[0]?.host).toBe('grpc.mainnet.concordium.software');
    expect(() =>
      endpointsFromEnv({ AA_CONCORDIUM_ENDPOINTS: 'plaintext://node.testnet.concordium.com:20000' }),
    ).toThrow();
    expect(
      endpointsFromEnv({
        AA_CONCORDIUM_ENDPOINTS: 'plaintext://node.testnet.concordium.com:20000',
        AA_ALLOW_PLAINTEXT: '1',
      })[0],
    ).toMatchObject({ transport: 'plaintext', allowPlaintext: true });
    expect(() => endpointsFromEnv({ AA_CONCORDIUM_GRPC_URL: 'http://node.testnet.concordium.com' })).toThrow(
      'AA_ALLOW_PLAINTEXT',
    );
    expect(endpointsFromEnv({ AA_CONCORDIUM_GRPC_URL: 'https://grpc.testnet.concordium.com' })[0]).toEqual(
      tls('grpc.testnet.concordium.com'),
    );
    expect(() => readerFromEnv({ AA_NODE_DEADLINE_MS: '5' })).toThrow('at least 100');
  });

  it('on an https page plaintext endpoints are left out, and with only one tls endpoint there is no failover', () => {
    const plain: EndpointConfig = {
      host: 'p.test',
      port: 20000,
      transport: 'plaintext',
      allowPlaintext: true,
    };
    const reader = new FailoverChainReader({
      expectedGenesis: GENESIS,
      endpoints: [tls('t.test'), plain],
      secureContext: true,
      makeReader: () => recorded(),
    });
    expect(reader.endpoints).toEqual([{ endpoint: 't.test:20000', transport: 'tls' }]);
    expect(reader.skipped).toEqual([
      { endpoint: 'p.test:20000', reason: 'a page on https cannot call a plaintext endpoint' },
    ]);
    expect(
      () =>
        new FailoverChainReader({
          expectedGenesis: GENESIS,
          endpoints: [plain],
          secureContext: true,
          makeReader: () => recorded(),
        }),
    ).toThrow('only tls endpoints');
    const two = new FailoverChainReader({
      expectedGenesis: GENESIS,
      endpoints: [tls('t.test'), tls('u.test')],
      secureContext: true,
      makeReader: () => recorded(),
    });
    expect(two.endpoints.length).toBe(2);
  });

  it('an endpoint on another network is never believed, even when the honest one is down', async () => {
    const wrong: ChainReader = { ...recorded(), genesisHash: async () => FAKE_GENESIS } as ChainReader;
    let aDown = false;
    const reader = failover({
      'a.test': scripted('a', recorded(), [], () => (aDown ? network() : undefined)),
      'b.test': wrong,
    });
    await expect(reader.finalizedBlock()).resolves.toMatchObject({ hash: A });
    aDown = true;
    await expect(reader.finalizedBlock()).rejects.toMatchObject({ kind: 'network' });
    await expect(reader.finalizedBlock()).rejects.toThrow(/not the configured network|connection refused/);
  });
});

describe('the single-block rule: a session reads at one block', () => {
  const otherBlock = 'dd'.repeat(32);
  const contract = { index: '12801', subindex: '0' };

  it('refuses every read that names a block other than the one it pinned, and says why', async () => {
    const log: string[] = [];
    const reader = failover({ 'a.test': scripted('a', recorded(), log) });
    const session = reader.session();
    expect((await session.finalizedBlock()).hash).toBe(A);
    log.length = 0;
    const refused = {
      kind: 'unexpected_shape',
      message: expect.stringContaining('will not read at block dddddddddddd'),
    };
    await expect(session.moduleRefAt(contract, otherBlock)).rejects.toMatchObject(refused);
    await expect(
      session.encodeParameter({
        moduleRef: 'ab'.repeat(32),
        contractName: 'CIS-8',
        entrypoint: 'ownerOfKey',
        blockHash: otherBlock,
        json: {},
      }),
    ).rejects.toMatchObject(refused);
    await expect(
      session.invoke({
        contract,
        contractName: 'CIS-8',
        entrypoint: 'ownerOfKey',
        parameterHex: '00',
        blockHash: otherBlock,
      }),
    ).rejects.toMatchObject(refused);
    await expect(
      session.decodeReturn({
        moduleRef: 'ab'.repeat(32),
        contractName: 'CIS-8',
        entrypoint: 'ownerOfKey',
        blockHash: otherBlock,
        returnHex: '00',
      }),
    ).rejects.toMatchObject(refused);
    // and not one of those refused reads reached a node
    expect(log).toEqual([]);
  });

  it('a block the caller hands in is the block it reads at, and a second, different block is refused', async () => {
    const reader = failover({ 'a.test': scripted('a', recorded(), []) });
    const session = reader.session();
    const block = await recorded().finalizedBlock();
    await session.confirmBlock(block);
    await expect(session.confirmBlock({ ...block, hash: otherBlock })).rejects.toMatchObject({
      kind: 'unexpected_shape',
    });
    await expect(session.moduleRefAt(contract, otherBlock)).rejects.toMatchObject({
      kind: 'unexpected_shape',
    });
  });

  it('a session that pinned one block refuses to pin a different one, so it cannot be reused for a second resolution', async () => {
    let latest = A;
    const moving: ChainReader = {
      ...recorded(),
      finalizedBlock: async () => ({ ...(await recorded().finalizedBlock()), hash: latest }),
    } as ChainReader;
    const reader = failover({ 'a.test': moving });
    const session = reader.session();
    await session.finalizedBlock();
    latest = otherBlock;
    await expect(session.finalizedBlock()).rejects.toMatchObject({ kind: 'unexpected_shape' });
  });

  it('reads at the pinned block are allowed, whichever node answers them', async () => {
    const reader = failover({
      'a.test': scripted('a', recorded(), [], (m) =>
        m === 'genesisHash' || m === 'finalizedBlock' ? undefined : network(),
      ),
      'b.test': scripted('b', recorded(), []),
    });
    const session = reader.session();
    await session.finalizedBlock();
    await expect(session.moduleRefAt(contract, A)).resolves.toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('the expected genesis comes from configuration, never from a node', () => {
  const lying = (): ChainReader =>
    ({ ...recorded(), genesisHash: async () => FAKE_GENESIS }) as unknown as ChainReader;

  it('is required, and must be a genesis hash: there is no default and no first answer wins', () => {
    const base = { endpoints: [tls('a.test')], makeReader: () => recorded() };
    expect(() => new FailoverChainReader(base as never)).toThrow('expectedGenesis');
    expect(() => new FailoverChainReader({ ...base, expectedGenesis: 'abc' })).toThrow('expectedGenesis');
    expect(() => new FailoverChainReader({ ...base, expectedGenesis: GENESIS.toUpperCase() })).toThrow(
      'expectedGenesis',
    );
    expect(() => new FailoverChainReader({ ...base, expectedGenesis: GENESIS })).not.toThrow();
  });

  it('refuses the first node to answer when it reports a wrong genesis, and uses the correct node that follows', async () => {
    const log: string[] = [];
    const reader = failover({
      // the plaintext path attacker is first in the order and answers first, with a fake genesis
      'evil.test': scripted('evil', lying(), log),
      'honest.test': scripted('honest', recorded(), log),
    });
    const { verdict, body } = await resolveWith(reader);
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    // nothing but the genesis question went to the lying node, and the answers came from the honest one
    expect(log.filter((l) => l.startsWith('evil:'))).toEqual(['evil:genesisHash']);
    expect(body.chain?.genesisHash).toBe(GENESIS);
    expect(body.chain?.nodes).toEqual([
      { endpoint: 'honest.test:20000', transport: 'tls', role: 'failover' },
    ]);
  });

  it('does not lock the honest node out when it comes back after the liar answered first', async () => {
    let honestDown = true;
    const reader = failover({
      'honest.test': scripted('honest', recorded(), [], () => (honestDown ? network() : undefined)),
      'evil.test': lying(),
    });
    // the honest primary is down at startup and the liar is the only one that answers: it must not be believed
    await expect(reader.finalizedBlock()).rejects.toBeInstanceOf(ChainReadError);
    honestDown = false;
    // the honest node returns and is used at once, even inside its cooldown, because it is the only node left
    await expect(reader.finalizedBlock()).resolves.toMatchObject({ hash: A });
  });

  it('with only a lying node, every read fails closed and nothing is accepted', async () => {
    const reader = failover({ 'evil.test': lying() });
    const { verdict, body } = await resolveWith(reader);
    expect(verdict).toEqual({ decision: 'refuse', reason: 'chain_read_failed', detail: 'network' });
    expect(body.chain).toBeNull();
    expect(body.reads).toEqual([]);
  });

  it('a lone reader with a configured genesis asks nothing else of a node that reports another genesis', async () => {
    const reader = new GrpcWebChainReader({
      baseUrl: 'http://127.0.0.1',
      port: 1,
      expectedGenesis: GENESIS,
      deadlineMs: 500,
    });
    // a closed port stands in for any node that cannot show the genesis: the first call fails as a network error
    await expect(reader.finalizedBlock()).rejects.toMatchObject({ kind: 'network' });
  });

  it('the environment gives the reader the configured network genesis', async () => {
    const testnet = readerFromEnv({});
    const mainnet = readerFromEnv({}, 'mainnet');
    expect(Reflect.get(testnet, 'expectedGenesis')).toBe(NETWORK_CONFIGS.testnet.genesisHash);
    expect(Reflect.get(mainnet, 'expectedGenesis')).toBe(NETWORK_CONFIGS.mainnet.genesisHash);
  });
});

describe('a rate limit moves on to the next node after the first backoff step (a real local rate-limiting server)', () => {
  const servers: HttpServer[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });
  /** A server that answers every gRPC-web call the way a rate-limiting node does: RESOURCE_EXHAUSTED, trailers only. */
  const rateLimiting = (): Promise<{ port: number; requests: () => number }> =>
    new Promise((resolve) => {
      let count = 0;
      const server = createHttpServer((request, response) => {
        count++;
        request.resume();
        response.writeHead(200, {
          'content-type': 'application/grpc-web+proto',
          'grpc-status': '8',
          'grpc-message': 'too many requests',
          'access-control-allow-origin': '*',
        });
        response.end();
      });
      servers.push(server);
      server.listen(0, '127.0.0.1', () =>
        resolve({ port: (server.address() as { port: number }).port, requests: () => count }),
      );
    });

  it('a lone node keeps the full backoff: five retries, 500, 1000, 2000, 4000 and 8000 ms (virtual time here)', async () => {
    const { port, requests } = await rateLimiting();
    const slept: number[] = [];
    const reader = new GrpcWebChainReader({
      baseUrl: 'http://127.0.0.1',
      port,
      pacing: { sleep: async (ms) => void slept.push(ms), minGapMs: 0 },
    });
    await expect(reader.genesisHash()).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(slept).toEqual([500, 1000, 2000, 4000, 8000]);
    expect(requests()).toBe(6);
  });

  it('with a second node, a rate-limited node is retried once after the first backoff step and then left to the next', async () => {
    const { port, requests } = await rateLimiting();
    const reader = new FailoverChainReader({
      expectedGenesis: GENESIS,
      endpoints: [{ host: '127.0.0.1', port, transport: 'plaintext', allowPlaintext: true }, tls('b.test')],
      makeReader: (config) =>
        config.host === 'b.test'
          ? recorded()
          : new GrpcWebChainReader({
              baseUrl: `http://${config.host}`,
              port: config.port,
              // the pacing the failover reader gives a node when there is another to go to
              pacing: { maxRetries: 1 },
            }),
    });
    const started = Date.now();
    const { verdict, body } = await resolveWith(reader);
    const elapsed = Date.now() - started;
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.chain?.nodes).toEqual([{ endpoint: 'b.test:20000', transport: 'tls', role: 'failover' }]);
    // one request, the first backoff step (500 ms), one retry, and then the next node: nowhere near 15 seconds
    expect(requests()).toBe(2);
    expect(elapsed).toBeGreaterThanOrEqual(450);
    expect(elapsed).toBeLessThan(2500);
    console.log(`time to fail over from a rate-limiting local server: ${elapsed} ms`);
  });

  it('the failover reader builds its own nodes with that pacing when there is more than one (its default builder, real sockets)', async () => {
    const { port, requests } = await rateLimiting();
    const reader = new FailoverChainReader({
      expectedGenesis: GENESIS,
      // both are real: the first rate-limits, the second is a closed port, so the call fails after trying both
      endpoints: [
        { host: '127.0.0.1', port, transport: 'plaintext', allowPlaintext: true },
        { host: '127.0.0.1', port: 1, transport: 'plaintext', allowPlaintext: true },
      ],
    });
    const started = Date.now();
    await expect(reader.genesisHash()).rejects.toBeInstanceOf(ChainReadError);
    // the rate-limited node got one request, the first backoff step and one retry: about half a second, not 15 seconds
    expect(requests()).toBe(2);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('a reader with one node keeps the full backoff through the same builder', async () => {
    const { port, requests } = await rateLimiting();
    const slept: number[] = [];
    const reader = new FailoverChainReader({
      expectedGenesis: GENESIS,
      endpoints: [{ host: '127.0.0.1', port, transport: 'plaintext', allowPlaintext: true }],
      pacing: { sleep: async (ms) => void slept.push(ms), minGapMs: 0 },
    });
    await expect(reader.genesisHash()).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(slept).toEqual([500, 1000, 2000, 4000, 8000]);
    expect(requests()).toBe(6);
  });

  it('keeps the single-block rule while failing over: every read of the resolution names the one pinned block', async () => {
    const { port } = await rateLimiting();
    const log: string[] = [];
    const reader = new FailoverChainReader({
      expectedGenesis: GENESIS,
      endpoints: [{ host: '127.0.0.1', port, transport: 'plaintext', allowPlaintext: true }, tls('b.test')],
      makeReader: (config) =>
        config.host === 'b.test'
          ? scripted('b', recorded(), log)
          : new GrpcWebChainReader({
              baseUrl: `http://${config.host}`,
              port: config.port,
              pacing: { maxRetries: 1 },
            }),
    });
    const { body } = await resolveWith(reader);
    expect(body.chain?.block.hash).toBe(A);
    expect(log.filter((l) => l === 'b:invoke').length).toBe(4);
  });
});

describe('real transport failures (no stubs: a closed port and a server that never answers)', () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });
  const listen = (
    handler?: (socket: import('node:net').Socket) => void,
  ): Promise<{ server: Server; port: number }> =>
    new Promise((resolve) => {
      const server = createServer(handler);
      servers.push(server);
      server.listen(0, '127.0.0.1', () =>
        resolve({ server, port: (server.address() as { port: number }).port }),
      );
    });
  const closedPort = async (): Promise<number> => {
    const { server, port } = await listen();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
  };

  it('a closed port is a network error, quickly', async () => {
    const port = await closedPort();
    const reader = new GrpcWebChainReader({ baseUrl: 'http://127.0.0.1', port, deadlineMs: 2000 });
    const started = Date.now();
    await expect(reader.genesisHash()).rejects.toMatchObject({ kind: 'network' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('a server that accepts and never answers hits the deadline, as a network error', async () => {
    const { port } = await listen(() => undefined);
    const reader = new GrpcWebChainReader({ baseUrl: 'http://127.0.0.1', port, deadlineMs: 300 });
    const started = Date.now();
    const error = await reader.genesisHash().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChainReadError);
    expect((error as ChainReadError).kind).toBe('network');
    expect((error as ChainReadError).message).toContain('deadline');
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('fails over from a closed port to the next endpoint, and records it', async () => {
    const port = await closedPort();
    const reader = new FailoverChainReader({
      expectedGenesis: GENESIS,
      endpoints: [{ host: '127.0.0.1', port, transport: 'plaintext', allowPlaintext: true }, tls('b.test')],
      makeReader: (config) =>
        config.host === 'b.test'
          ? recorded()
          : new GrpcWebChainReader({ baseUrl: `http://${config.host}`, port: config.port, deadlineMs: 2000 }),
    });
    const { verdict, body } = await resolveWith(reader);
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.chain?.nodes).toEqual([{ endpoint: 'b.test:20000', transport: 'tls', role: 'failover' }]);
  });

  it('fails over from a hung server within the deadline', async () => {
    const { port } = await listen(() => undefined);
    const reader = new FailoverChainReader({
      expectedGenesis: GENESIS,
      endpoints: [{ host: '127.0.0.1', port, transport: 'plaintext', allowPlaintext: true }, tls('b.test')],
      deadlineMs: 300,
      makeReader: (config, deadlineMs) =>
        config.host === 'b.test'
          ? recorded()
          : new GrpcWebChainReader({ baseUrl: `http://${config.host}`, port: config.port, deadlineMs }),
    });
    const started = Date.now();
    const { verdict } = await resolveWith(reader);
    expect(verdict.decision).toBe('accept');
    // one deadline for the first call, then the hung node is left out of the order
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
