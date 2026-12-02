import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAgentRecordExt, readAgentOfExt } from '../src/registry.js';
import type { RegistryAddresses } from '../src/types.js';
import { FIXTURES_DIR } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';

// RECORDED read only from the live Concordium testnet and mainnet by scripts/record-agent-ext.ts: real agents that have
// both an agent_uri and a metadata_hash, picked from the public indexer list, with what the indexer reported for them.
interface AgentFixture {
  name: string;
  network: 'testnet' | 'mainnet';
  registry: RegistryAddresses;
  token: string;
  block: { hash: string; height: string };
  indexer: {
    token_id: number;
    owner_account: string;
    agent_uri: string;
    metadata_hash_hex: string;
    agent_wallet: string | null;
    status: string;
  };
  calls: RecordedCall[];
}
const dir = resolve(FIXTURES_DIR, 'agent-ext');
const fixtures = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as AgentFixture);

describe('real agents that have both an agent_uri and a metadata_hash', () => {
  it('there are at least two on testnet and at least one on mainnet, with different card hosts', () => {
    expect(fixtures.filter((f) => f.network === 'testnet').length).toBeGreaterThanOrEqual(2);
    expect(fixtures.filter((f) => f.network === 'mainnet').length).toBeGreaterThanOrEqual(1);
    const hosts = new Set(fixtures.map((f) => new URL(f.indexer.agent_uri).host));
    expect(hosts.size).toBeGreaterThanOrEqual(3);
  });

  describe.each(fixtures.map((f) => [f.name, f] as const))('%s', (_name, f) => {
    it('parseAgentRecordExt returns the right uri and a 64 hex hash that equals the indexer hash', async () => {
      const { record } = await readAgentOfExt(
        new RecordedChainReader(f.calls),
        f.registry,
        f.token,
        f.block.hash,
      );
      expect(record).not.toBeNull();
      expect(record?.agentUri).toBe(f.indexer.agent_uri);
      expect(record?.metadataHash).toMatch(/^[0-9a-f]{64}$/);
      expect(record?.metadataHash).toBe(f.indexer.metadata_hash_hex);
    });

    it('the rest of the record agrees with the indexer too: token, owner, wallet and status', async () => {
      const { record } = await readAgentOfExt(
        new RecordedChainReader(f.calls),
        f.registry,
        f.token,
        f.block.hash,
      );
      expect(record).toMatchObject({
        owner: f.indexer.owner_account,
        status: f.indexer.status,
        agentWallet: f.indexer.agent_wallet,
        tokenId: f.token,
      });
    });

    it('was read at the pinned block, through the registered CIS-8004 module', () => {
      const invoke = f.calls.find((c) => c.method === 'invoke');
      expect((invoke?.args as { blockHash: string }).blockHash).toBe(f.block.hash);
      expect((invoke?.args as { entrypoint: string }).entrypoint).toBe('agentOf');
    });
  });
});

describe('parseAgentRecordExt, the bytes of the hash', () => {
  const record = (hash: unknown, uri: unknown = { None: [] }) => ({
    Some: [
      {
        token_id: '0100000000000000',
        owner_account: '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann',
        status: { Active: [] },
        agent_wallet: { None: [] },
        external_reference: { None: [] },
        revocation_reason: { None: [] },
        revoked_at: { None: [] },
        agent_uri: uri,
        metadata_hash: hash,
      },
    ],
  });
  const bytes = <T>(make: (i: number) => T): { Some: [T[]] } => ({
    Some: [Array.from({ length: 32 }, (_v, i) => make(i * 8))],
  });
  const expected = Array.from({ length: 32 }, (_v, i) => (i * 8).toString(16).padStart(2, '0')).join('');

  it('reads the BigInt bytes the SDK produces live, the decimal strings a fixture holds, and plain numbers', () => {
    expect(parseAgentRecordExt(record(bytes((n) => BigInt(n))))?.metadataHash).toBe(expected);
    expect(parseAgentRecordExt(record(bytes((n) => String(n))))?.metadataHash).toBe(expected);
    expect(parseAgentRecordExt(record(bytes((n) => n)))?.metadataHash).toBe(expected);
  });

  it('reads no hash and no uri as null, and a uri as itself', () => {
    expect(parseAgentRecordExt(record({ None: [] }))).toMatchObject({ metadataHash: null, agentUri: null });
    expect(
      parseAgentRecordExt(record({ None: [] }, { Some: ['https://example.invalid/card.json'] }))?.agentUri,
    ).toBe('https://example.invalid/card.json');
  });

  it.each([
    ['a byte above 255 (BigInt)', bytes((n) => (n === 8 ? 256n : BigInt(n)))],
    ['a negative byte (BigInt)', bytes((n) => (n === 8 ? -1n : BigInt(n)))],
    ['a byte above 255 (string)', bytes((n) => (n === 8 ? '256' : String(n)))],
    ['a byte with a leading zero (string)', bytes((n) => (n === 8 ? '08' : String(n)))],
    ['a byte that is not a number', bytes((n) => (n === 8 ? 'x' : String(n)))],
    ['a fractional byte', bytes((n) => (n === 8 ? 1.5 : n))],
    ['a nested byte', bytes((n) => (n === 8 ? [8] : n))],
    ['31 bytes', { Some: [Array.from({ length: 31 }, () => 1n)] }],
    ['33 bytes', { Some: [Array.from({ length: 33 }, () => 1n)] }],
    ['a hex string where bytes are expected', { Some: ['ab'.repeat(32)] }],
    ['a wrapped option', { Some: [{ Some: [] }] }],
  ])('fails closed on %s', (_name, hash) => {
    expect(() => parseAgentRecordExt(record(hash))).toThrow('unexpected field metadata_hash');
  });
});
