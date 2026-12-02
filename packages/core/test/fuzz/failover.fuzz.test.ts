import { createServer, type Server, type Socket } from 'node:net';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FailoverChainReader, type EndpointConfig } from '../../src/chain/failover-reader.js';
import { GrpcWebChainReader } from '../../src/chain/grpc-web-reader.js';
import { ChainReadError } from '../../src/chain/pacer.js';
import type { ChainReader } from '../../src/chain/reader.js';
import { NETWORK_CONFIGS } from '../../src/networks.js';
import { finalizeReceiptV2 } from '../../src/receipt.js';
import { replay } from '../../src/replay.js';
import { resolveV2 } from '../../src/resolver-v2.js';
import { loadNamespaceCase } from '../support/fixtures.js';
import { announce, fuzz } from '../support/fuzz.js';
import { RecordedChainReader } from '../support/recorded-reader.js';

announce('failover.fuzz');

const GENESIS = NETWORK_CONFIGS.testnet.genesisHash;
// RECORDED from the live testnet, the same payer key at two different finalized blocks whose state differs: at block
// "now" the agent is linked under eip155:84532 and the bare key is revoked; at block "step1" the agent is linked to the
// bare key and the key is Active in both namespaces. A read taken from the wrong one of the two shows in its bytes.
const now = loadNamespaceCase('payer-migrated-now');
const step1 = loadNamespaceCase('payer-migration-step1');
const BLOCK_NOW = (now.block as { hash: string }).hash;
const BLOCK_STEP1 = (step1.block as { hash: string }).hash;
const BOTH_CALLS = [...now.calls, ...step1.calls];

type Kind = 'now' | 'step1' | 'refused' | 'hung' | 'wrong-genesis' | 'now-then-dies';
const KINDS: Kind[] = ['now', 'step1', 'refused', 'hung', 'wrong-genesis', 'now-then-dies'];
const DEADLINE_MS = 150;

describe('the failover reader over generated failure sequences', () => {
  const servers: Server[] = [];
  const closedPorts: number[] = [];
  const hungPorts: number[] = [];
  /** Connections that reached the listener standing for a plaintext endpoint nobody allowed. */
  let honeypotConnections = 0;
  let honeypotPort = 0;

  const listen = (onConnection?: (socket: Socket) => void): Promise<{ server: Server; port: number }> =>
    new Promise((resolve) => {
      const server = createServer(onConnection);
      servers.push(server);
      server.listen(0, '127.0.0.1', () =>
        resolve({ server, port: (server.address() as { port: number }).port }),
      );
    });

  beforeAll(async () => {
    for (let i = 0; i < 4; i++) {
      // a real closed port: bind, learn the number, close
      const { server, port } = await listen();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closedPorts.push(port);
      // a real server that accepts the connection and never answers
      hungPorts.push((await listen(() => undefined)).port);
    }
    honeypotPort = (await listen(() => void honeypotConnections++)).port;
  });
  afterAll(() => {
    for (const s of servers) s.close();
  });

  /** Builds the endpoints and the reader builder for a generated list of kinds. */
  function build(kinds: Kind[], allowPlaintext: boolean[], diesAfter: number[]) {
    const endpoints: EndpointConfig[] = kinds.map((kind, i) => {
      if (kind === 'refused')
        return {
          host: '127.0.0.1',
          port: closedPorts[i]!,
          transport: 'plaintext',
          allowPlaintext: allowPlaintext[i] ?? true,
        };
      if (kind === 'hung')
        return {
          host: '127.0.0.1',
          port: hungPorts[i]!,
          transport: 'plaintext',
          allowPlaintext: allowPlaintext[i] ?? true,
        };
      return { host: `${kind}-${i}.test`, port: 20000, transport: 'tls' };
    });
    const makeReader = (config: EndpointConfig, deadlineMs: number): ChainReader => {
      const i = endpoints.findIndex((e) => e.host === config.host && e.port === config.port);
      const kind = kinds[i]!;
      if (kind === 'refused' || kind === 'hung')
        return new GrpcWebChainReader({ baseUrl: `http://${config.host}`, port: config.port, deadlineMs });
      if (kind === 'step1') {
        // recorded at a pinned historical block, so the recording holds that block's info but no "latest block" call:
        // the node is one whose latest finalized block was that one
        const recorded = new RecordedChainReader(step1.calls);
        return {
          ...recorded,
          finalizedBlock: () => recorded.blockInfo(BLOCK_STEP1),
        } as unknown as ChainReader;
      }
      const base = new RecordedChainReader(now.calls);
      if (kind === 'wrong-genesis')
        return { ...base, genesisHash: async () => '99'.repeat(32) } as unknown as ChainReader;
      if (kind === 'now') return base;
      // answers a few calls, then stops: a node that dies in the middle of a resolution
      let served = 0;
      const limit = diesAfter[i] ?? 3;
      const guard =
        <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
        (...args: A): Promise<R> =>
          ++served > limit
            ? Promise.reject(new ChainReadError('network', 'the node stopped answering'))
            : fn(...args);
      return {
        genesisHash: guard(() => base.genesisHash()),
        finalizedBlock: guard(() => base.finalizedBlock()),
        blockInfo: guard((h: string) => base.blockInfo(h)),
        moduleRefAt: guard((...a: Parameters<ChainReader['moduleRefAt']>) => base.moduleRefAt(...a)),
        encodeParameter: guard((...a: Parameters<ChainReader['encodeParameter']>) =>
          base.encodeParameter(...a),
        ),
        invoke: guard((...a: Parameters<ChainReader['invoke']>) => base.invoke(...a)),
        decodeReturn: guard((...a: Parameters<ChainReader['decodeReturn']>) => base.decodeReturn(...a)),
      };
    };
    return { endpoints, makeReader };
  }

  const resolve = (reader: FailoverChainReader) =>
    resolveV2({
      paymentPayload: now.paymentPayload,
      requirements: now.requirements,
      policy: now.policy,
      reader,
      nowUnix: now.nowUnix,
    });

  const kindsArb = fc.array(fc.constantFrom(...KINDS), { minLength: 1, maxLength: 4 });
  const diesArb = fc.array(fc.integer({ min: 1, max: 7 }), { minLength: 4, maxLength: 4 });

  it('never returns reads from two different blocks in one resolution, whatever fails in whatever order', async () => {
    let accepted = 0;
    let refused = 0;
    await fc.assert(
      fc.asyncProperty(kindsArb, diesArb, async (kinds, dies) => {
        const { endpoints, makeReader } = build(kinds, [], dies);
        const reader = new FailoverChainReader({
          expectedGenesis: GENESIS,
          endpoints,
          deadlineMs: DEADLINE_MS,
          makeReader,
          sleep: async () => undefined,
        });
        const started = Date.now();
        const { verdict, body } = await resolve(reader);
        expect(Date.now() - started).toBeLessThan(15_000);

        // the resolution never tried to read at a second block: that would be refused as an unexpected shape
        if (verdict.reason === 'chain_read_failed') expect(verdict.detail).not.toBe('unexpected_shape');
        // a node on another network is never one of the nodes that served it
        for (const node of body.chain?.nodes ?? []) {
          const i = endpoints.findIndex((e) => `${e.host}:${e.port}` === node.endpoint);
          // a node that could not answer, or that is on another network, cannot be the one the reads came from
          expect(['refused', 'hung', 'wrong-genesis']).not.toContain(kinds[i]);
        }

        if (verdict.decision === 'accept') {
          accepted++;
          const block = body.chain!.block.hash;
          expect([BLOCK_NOW, BLOCK_STEP1]).toContain(block);
          // every read of the receipt is the answer at that one block: replayed over the recordings of both blocks,
          // which differ, a read taken from the other block would not match its bytes
          const receipt = await finalizeReceiptV2(body, {});
          const report = await replay(receipt, {
            reader: new RecordedChainReader(BOTH_CALLS),
            recorderAccountability: false,
          });
          expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
          expect(body.reads.length).toBe(4);
        } else {
          refused++;
          expect(verdict.decision).toBe('refuse');
        }
      }),
      fuzz(40),
    );
    // both outcomes were met, so neither half of the property passed by never happening
    expect(accepted).toBeGreaterThan(3);
    expect(refused).toBeGreaterThan(0);
  }, 120_000);

  it('uses the block of the first healthy node, when every node before it is dead or on another network', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom<Kind>('refused', 'hung', 'wrong-genesis'), { maxLength: 2 }),
        fc.constantFrom<Kind>('now', 'step1'),
        fc.array(fc.constantFrom<Kind>('now', 'step1', 'refused'), { maxLength: 1 }),
        async (dead, healthy, after) => {
          const kinds = [...dead, healthy, ...after];
          const { endpoints, makeReader } = build(kinds, [], []);
          const reader = new FailoverChainReader({
            expectedGenesis: GENESIS,
            endpoints,
            deadlineMs: DEADLINE_MS,
            makeReader,
            sleep: async () => undefined,
          });
          const { verdict, body } = await resolve(reader);
          expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
          expect(body.chain?.block.hash).toBe(healthy === 'now' ? BLOCK_NOW : BLOCK_STEP1);
          expect(body.binding.matched).toBe(healthy === 'now' ? 'eip155:84532' : 'eip155');
          expect(body.chain?.nodes?.[0]?.role).toBe(dead.length === 0 ? 'primary' : 'failover');
        },
      ),
      fuzz(25),
    );
  }, 120_000);

  it('with the cross-check on, an accepted receipt never records a node that disagreed', async () => {
    await fc.assert(
      fc.asyncProperty(kindsArb, async (kinds) => {
        const { endpoints, makeReader } = build(kinds, [], []);
        const reader = new FailoverChainReader({
          expectedGenesis: GENESIS,
          endpoints,
          deadlineMs: DEADLINE_MS,
          crossCheck: true,
          makeReader,
          sleep: async () => undefined,
        });
        const { verdict, body } = await resolve(reader);
        if (verdict.decision === 'accept') {
          for (const node of body.chain?.nodes ?? [])
            if (node.role === 'crosscheck') expect(node.agreed).toBe(true);
        }
        // a second healthy node on another block cannot confirm the pinned block, so it is a refusal, not an accept
        const healthy = kinds.filter((k) => k === 'now' || k === 'step1');
        if (
          healthy.length >= 2 &&
          new Set(healthy).size === 2 &&
          kinds.every((k) => k === 'now' || k === 'step1')
        ) {
          expect(verdict).toMatchObject({ decision: 'refuse', reason: 'chain_read_failed' });
        }
      }),
      fuzz(30),
    );
  }, 120_000);

  it('never connects to a plaintext endpoint that was not explicitly allowed, and refuses to be built with one', async () => {
    const before = honeypotConnections;
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.constantFrom<'tls' | 'allowed' | 'not-allowed' | 'undefined-flag'>(
            'tls',
            'allowed',
            'not-allowed',
            'undefined-flag',
          ),
          {
            minLength: 1,
            maxLength: 4,
          },
        ),
        async (flags) => {
          const endpoints: EndpointConfig[] = flags.map((flag, i) => {
            if (flag === 'tls') return { host: `tls-${i}.test`, port: 20000, transport: 'tls' };
            if (flag === 'allowed')
              return {
                host: '127.0.0.1',
                port: closedPorts[i]!,
                transport: 'plaintext',
                allowPlaintext: true,
              };
            // a plaintext endpoint whose flag is false or missing, pointing at a listener that counts connections
            const notAllowed: EndpointConfig = {
              host: '127.0.0.1',
              port: honeypotPort,
              transport: 'plaintext',
            };
            if (flag === 'not-allowed') notAllowed.allowPlaintext = false;
            return i === flags.findIndex((f) => f === flag)
              ? notAllowed
              : { ...notAllowed, port: honeypotPort + 1 + i };
          });
          const unflagged = flags.some((f) => f === 'not-allowed' || f === 'undefined-flag');
          const construct = () =>
            new FailoverChainReader({
              expectedGenesis: GENESIS,
              endpoints,
              deadlineMs: DEADLINE_MS,
              makeReader: (config) =>
                config.transport === 'tls'
                  ? new RecordedChainReader(now.calls)
                  : new GrpcWebChainReader({
                      baseUrl: `http://${config.host}`,
                      port: config.port,
                      deadlineMs: DEADLINE_MS,
                    }),
            });
          if (unflagged) {
            expect(construct).toThrow(/plaintext/);
          } else {
            const reader = construct();
            for (const e of reader.endpoints)
              if (e.transport === 'plaintext')
                expect(
                  endpoints.some((c) => `${c.host}:${c.port}` === e.endpoint && c.allowPlaintext === true),
                ).toBe(true);
          }
        },
      ),
      fuzz(60),
    );
    // not one connection reached the listener of an endpoint that was never allowed
    expect(honeypotConnections).toBe(before);
  });

  it('a plaintext endpoint on an https page is left out, whether or not it was allowed', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom<'tls' | 'plain'>('tls', 'plain'), { minLength: 1, maxLength: 4 }),
        async (flags) => {
          const endpoints: EndpointConfig[] = flags.map((f, i) =>
            f === 'tls'
              ? { host: `tls-${i}.test`, port: 20000, transport: 'tls' }
              : { host: `plain-${i}.test`, port: 20000, transport: 'plaintext', allowPlaintext: true },
          );
          const make = () =>
            new FailoverChainReader({
              expectedGenesis: GENESIS,
              endpoints,
              secureContext: true,
              makeReader: () => new RecordedChainReader(now.calls),
            });
          if (!flags.includes('tls')) expect(make).toThrow(/only tls/);
          else expect(make().endpoints.every((e) => e.transport === 'tls')).toBe(true);
        },
      ),
      fuzz(60),
    );
  });
});
