import { AccountAddress, BlockHash, CcdAmount } from '@concordium/web-sdk';
import { describe, expect, it } from 'vitest';
import { FailoverChainReader, type EndpointConfig } from '../src/chain/failover-reader.js';
import { GrpcWebChainReader } from '../src/chain/grpc-web-reader.js';
import { ChainReadError } from '../src/chain/pacer.js';
import type { ChainReader, TransactionRecord } from '../src/chain/reader.js';
import { NETWORK_CONFIGS } from '../src/networks.js';

// A transaction the website's wallet has just submitted is, for a moment, not known to the node this service asks (the wallet
// uses its own node), then received, then committed to a block, then finalized. Each is an ordinary answer, never a failure. The
// first manual run answered "chain_unavailable" for this window: a node that says NOT_FOUND was thrown as an error, and a
// transaction committed to a block but not finalized (its summary is under `outcomes`, not `outcome`) was a TypeError.
const HASH = 'ab'.repeat(32);
const BLOCK = 'cd'.repeat(32);
// the SDK's `fromBuffer` takes the ArrayBuffer itself, not a view of it
const SENDER = AccountAddress.fromBuffer(new Uint8Array(32).fill(9).buffer);
const SPONSOR = AccountAddress.fromBuffer(new Uint8Array(32).fill(3).buffer);

const summary = {
  type: 'accountTransaction',
  transactionType: 'update',
  sender: SENDER,
  cost: CcdAmount.fromMicroCcd(1n),
  sponsor: { sponsor: SPONSOR, cost: CcdAmount.fromMicroCcd(23_533_417n) },
};
const inBlock = { blockHash: BlockHash.fromHexString(BLOCK), summary };

/** A reader over a stand-in for the SDK's client: only the status of a transaction. */
function readerAnswering(answer: () => Promise<unknown>): GrpcWebChainReader {
  const reader = new GrpcWebChainReader({ pacing: { minGapMs: 0, maxRetries: 0 } });
  (reader as unknown as { client: unknown }).client = { getBlockItemStatus: answer };
  return reader;
}

const notFound = () =>
  Promise.reject(Object.assign(new Error('transaction%20not%20found.'), { code: 'NOT_FOUND' }));

describe('the status of a transaction as the node reports it', () => {
  it('is null for a transaction the node does not know (NOT_FOUND, percent-encoded as the node sends it)', async () => {
    expect(await readerAnswering(notFound).transactionByHash(HASH)).toBeNull();
    for (const text of ['transaction not found', 'Transaction%20Not%20Found.', 'transaction+not+found']) {
      const reader = readerAnswering(() =>
        Promise.reject(Object.assign(new Error(text), { code: 'NOT_FOUND' })),
      );
      expect(await reader.transactionByHash(HASH), text).toBeNull();
    }
  });

  it('is null for a transaction the node has only received', async () => {
    expect(
      await readerAnswering(() => Promise.resolve({ status: 'received' })).transactionByHash(HASH),
    ).toBeNull();
  });

  it('is a record that is not finalized for a transaction committed to a block (its summary is under outcomes)', async () => {
    const record = await readerAnswering(() =>
      Promise.resolve({ status: 'committed', outcomes: [inBlock] }),
    ).transactionByHash(HASH);
    expect(record).toMatchObject({
      hash: HASH,
      blockHash: BLOCK,
      finalized: false,
      success: true,
      sender: SENDER.address,
      sponsor: SPONSOR.address,
      cost: '23533417',
    });
  });

  it('is a finalized record for a finalized transaction, with the sponsor’s fee as its cost', async () => {
    const record = await readerAnswering(() =>
      Promise.resolve({ status: 'finalized', outcome: inBlock }),
    ).transactionByHash(HASH);
    expect(record).toMatchObject({ finalized: true, cost: '23533417', blockHash: BLOCK });
  });

  it('is null, not a crash, for a committed status with no outcome the SDK could read', async () => {
    expect(
      await readerAnswering(() => Promise.resolve({ status: 'committed', outcomes: [] })).transactionByHash(
        HASH,
      ),
    ).toBeNull();
    expect(
      await readerAnswering(() =>
        Promise.resolve({ status: 'committed', outcomes: [{ blockHash: inBlock.blockHash, summary: null }] }),
      ).transactionByHash(HASH),
    ).toBeNull();
  });

  it('still throws when the node cannot be read: a network error, a rate limit, anything else', async () => {
    for (const [text, kind] of [
      ['read ECONNRESET', 'network'],
      ['429 too many requests', 'rate_limited'],
      ['something unexpected', 'invoke_failed'],
    ] as const) {
      const error = await readerAnswering(() => Promise.reject(new Error(text)))
        .transactionByHash(HASH)
        .catch((e: unknown) => e);
      expect(error, text).toBeInstanceOf(ChainReadError);
      expect((error as ChainReadError).kind, text).toBe(kind);
    }
    // a block that is not known is not a transaction that is not known: it stays an error
    const block = await readerAnswering(() =>
      Promise.reject(Object.assign(new Error('block not found'), { code: 'NOT_FOUND' })),
    )
      .transactionByHash(HASH)
      .catch((e: unknown) => e);
    expect(block).toBeInstanceOf(ChainReadError);
    expect((block as ChainReadError).kind).toBe('block_unavailable');
  });
});

// ---- several nodes: "not known here" is a miss, and the next node is asked ----

const GENESIS = NETWORK_CONFIGS.testnet.genesisHash;
const tls = (host: string): EndpointConfig => ({ host, port: 20000, transport: 'tls' });
const RECORD = { hash: HASH, finalized: true, success: true, cost: '1' } as unknown as TransactionRecord;

function node(answer: () => Promise<TransactionRecord | null>, log: string[], name: string): ChainReader {
  return {
    genesisHash: () => Promise.resolve(GENESIS),
    transactionByHash: () => {
      log.push(name);
      return answer();
    },
  } as unknown as ChainReader;
}

function failover(answers: Record<string, () => Promise<TransactionRecord | null>>, log: string[]) {
  return new FailoverChainReader({
    endpoints: Object.keys(answers).map(tls),
    expectedGenesis: GENESIS,
    makeReader: (config) => node(answers[config.host]!, log, config.host),
  });
}

describe('a transaction through several nodes', () => {
  it('asks the next node when the first does not know it, and answers with the record if one has it', async () => {
    const log: string[] = [];
    const reader = failover({ a: () => Promise.resolve(null), b: () => Promise.resolve(RECORD) }, log);
    expect(await reader.transactionByHash!(HASH)).toBe(RECORD);
    expect(log).toEqual(['a', 'b']);
  });

  it('does not ask the second node when the first has it', async () => {
    const log: string[] = [];
    const reader = failover({ a: () => Promise.resolve(RECORD), b: () => Promise.resolve(null) }, log);
    expect(await reader.transactionByHash!(HASH)).toBe(RECORD);
    expect(log).toEqual(['a']);
  });

  it('answers null when no node knows it', async () => {
    const log: string[] = [];
    const reader = failover({ a: () => Promise.resolve(null), b: () => Promise.resolve(null) }, log);
    expect(await reader.transactionByHash!(HASH)).toBeNull();
    expect(log).toEqual(['a', 'b']);
  });

  it('answers null when one node does not know it and the other cannot be read (a miss is an answer, a failure is not)', async () => {
    const log: string[] = [];
    const reader = failover(
      { a: () => Promise.resolve(null), b: () => Promise.reject(new ChainReadError('network', 'down')) },
      log,
    );
    expect(await reader.transactionByHash!(HASH)).toBeNull();
  });

  it('fails when every node fails, as before', async () => {
    const log: string[] = [];
    const reader = failover(
      {
        a: () => Promise.reject(new ChainReadError('network', 'down')),
        b: () => Promise.reject(new ChainReadError('network', 'down too')),
      },
      log,
    );
    await expect(reader.transactionByHash!(HASH)).rejects.toMatchObject({ kind: 'network' });
  });

  it('with one node, null is returned as it is', async () => {
    const reader = failover({ only: () => Promise.resolve(null) }, []);
    expect(await reader.transactionByHash!(HASH)).toBeNull();
  });
});
