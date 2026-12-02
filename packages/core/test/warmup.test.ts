import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BlockInfo, ChainReader, DecodeArgs, EncodeArgs, InvokeArgs } from '../src/chain/reader.js';
import { NETWORKS, TESTNET_GENESIS_HASH, TESTNET_REGISTRY, warmRegistryReads } from '../src/registry.js';
import { FIXTURES_DIR } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';

// RECORDED from the live Concordium testnet by scripts/record-warmup.ts: the reads warmRegistryReads makes.
const recorded = JSON.parse(readFileSync(resolve(FIXTURES_DIR, 'warmup/warmup.calls.json'), 'utf8')) as {
  calls: RecordedCall[];
  block: { hash: string; height: string };
};

/** Counts the calls made through it to a recorded reader. A tally, not a stand-in: the answers are the recorded ones. */
class Counting implements ChainReader {
  readonly seen: string[] = [];
  constructor(private readonly inner: ChainReader) {}
  genesisHash = () => (this.seen.push('genesisHash'), this.inner.genesisHash());
  finalizedBlock = (): Promise<BlockInfo> => (this.seen.push('finalizedBlock'), this.inner.finalizedBlock());
  blockInfo = (hash: string) => (this.seen.push('blockInfo'), this.inner.blockInfo(hash));
  moduleRefAt = (...a: Parameters<ChainReader['moduleRefAt']>) => (
    this.seen.push('moduleRefAt'),
    this.inner.moduleRefAt(...a)
  );
  encodeParameter = (a: EncodeArgs) => (
    this.seen.push(`encodeParameter:${a.contractName}`),
    this.inner.encodeParameter(a)
  );
  invoke = (a: InvokeArgs) => (this.seen.push(`invoke:${a.contractName}`), this.inner.invoke(a));
  decodeReturn = (a: DecodeArgs) => (
    this.seen.push(`decodeReturn:${a.contractName}`),
    this.inner.decodeReturn(a)
  );
}

describe('warmRegistryReads', () => {
  it('does what a resolution does for both registries, and nothing else', async () => {
    const reader = new Counting(new RecordedChainReader(recorded.calls));
    const result = await warmRegistryReads(reader, TESTNET_REGISTRY);
    expect(result.block).toEqual(recorded.block);
    expect(reader.seen.filter((s) => s === 'genesisHash')).toHaveLength(1);
    expect(reader.seen.filter((s) => s === 'finalizedBlock')).toHaveLength(1);
    expect(reader.seen.filter((s) => s === 'moduleRefAt')).toHaveLength(2);
    for (const contract of ['CIS-8', 'CIS-8004']) {
      for (const step of ['encodeParameter', 'invoke', 'decodeReturn'])
        expect(
          reader.seen.filter((s) => s === `${step}:${contract}`),
          `${step} ${contract}`,
        ).toHaveLength(1);
    }
    // only reads: this interface has no way to write, and the calls above are all the reader was asked
    expect(reader.seen).toHaveLength(10);
  });

  it('throws when the chain cannot be read, so the caller can log it: warming is a speed-up, not a requirement', async () => {
    await expect(warmRegistryReads(new RecordedChainReader([]), TESTNET_REGISTRY)).rejects.toThrow();
  });
});

describe('the networks this build trusts', () => {
  it('lists the testnet with its genesis hash and its registries, and nothing else', () => {
    expect(Object.keys(NETWORKS)).toEqual(['testnet']);
    expect(NETWORKS.testnet.genesisHash).toBe(TESTNET_GENESIS_HASH);
    expect(NETWORKS.testnet.registry).toBe(TESTNET_REGISTRY);
  });

  it('the testnet genesis hash is the one the recorded testnet reads carry', () => {
    const genesis = recorded.calls.find((c) => c.method === 'genesisHash')?.result;
    expect(genesis).toBe(TESTNET_GENESIS_HASH);
  });
});
