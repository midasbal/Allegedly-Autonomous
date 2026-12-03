// Test support for the native Concordium rail. A CONSTRUCTED chain, not a recorded one: a registry of agents (owner, status,
// registered wallet), the signing keys of accounts, optional owner metadata (the mandate), and finalized transactions. It
// answers the same ChainReader calls the real node reader does, with the same move-the-bytes-and-decode-them shape that
// support/mandate-reader.ts uses, so the resolver and the replay run their real code over it. Nothing here is a recorded
// chain response: the live runs of the native rail are recorded separately.
import type { AccountKeysRecord, BlockInfo, ChainReader, TransactionRecord } from '../../src/chain/reader.js';
import { ChainReadError } from '../../src/chain/pacer.js';
import { TESTNET_GENESIS_HASH } from '../../src/registry.js';

export interface WorldAgent {
  owner: string;
  status?: 'Active' | 'Revoked';
  /** The registered wallet, or null for an agent with none. */
  wallet: string | null;
  /** The EVM key (compressed, lowercase hex) the agent stands behind, and the namespace it is bound under. */
  externalKey?: { namespace: string; publicKey: string };
}

export interface NativeWorld {
  genesis: string;
  block: BlockInfo;
  agents: Record<string, WorldAgent>;
  keys: Record<string, AccountKeysRecord>;
  /** token -> metadata key -> value in hex (absent: no entry). */
  metadata: Record<string, Record<string, string>>;
  transactions: Record<string, TransactionRecord>;
  /** The protocol-level tokens the chain knows at the world's block, by id, with their decimals. */
  tokens: Record<string, number>;
  /** The key registry's EVM bindings, by `<namespace>|<compressed public key hex>`: who owns the key. */
  evmKeys: Record<string, { owner: string; status?: 'Active' | 'Revoked' }>;
}

export const WORLD_BLOCK: BlockInfo = {
  hash: 'b'.repeat(64),
  height: '1000',
  slotTime: '2026-12-03T10:00:00.000Z',
  finalized: true,
} as BlockInfo;

export const newWorld = (over: Partial<NativeWorld> = {}): NativeWorld => ({
  genesis: TESTNET_GENESIS_HASH,
  block: WORLD_BLOCK,
  agents: {},
  keys: {},
  metadata: {},
  transactions: {},
  tokens: { EUDemo: 6 },
  evmKeys: {},
  ...over,
});

const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex');
const textOf = (hex: string): string => Buffer.from(hex, 'hex').toString('utf8');
const MODULE_REF = 'c'.repeat(64);

/** What agentOf returns for an agent, in the SDK's decoded JSON form. */
const agentRecord = (token: string, a: WorldAgent): unknown => ({
  Some: [
    {
      token_id: token,
      owner_account: a.owner,
      status: { [a.status ?? 'Active']: [] },
      agent_wallet: a.wallet === null ? { None: [] } : { Some: [a.wallet] },
      external_reference: a.externalKey === undefined ? { None: [] } : { Some: [{ Cis8: [] }] },
      revocation_reason: { None: [] },
      revoked_at: { None: [] },
      agent_uri: { None: [] },
      metadata_hash: { None: [] },
    },
  ],
});

interface EncodedKey {
  namespace: string;
  public_key: number[];
}
const keyIdOf = (k: EncodedKey): string => `${k.namespace}|${Buffer.from(k.public_key).toString('hex')}`;

export interface CountingNativeReader extends ChainReader {
  /** Every call that reached the node, by name, in order: 'accountKeys', 'invoke:agentOf', 'transactionByHash' ... */
  calls: string[];
}

export function nativeReader(world: NativeWorld): CountingNativeReader {
  const calls: string[] = [];
  const block = (hash: string): BlockInfo => {
    if (hash !== world.block.hash)
      throw new ChainReadError('block_unavailable', 'no such block in the test world');
    return world.block;
  };
  return {
    calls,
    genesisHash: () => Promise.resolve(world.genesis),
    finalizedBlock: () => Promise.resolve(world.block),
    blockInfo: (hash) => Promise.resolve(block(hash)),
    moduleRefAt: () => Promise.resolve(MODULE_REF),
    encodeParameter: (args) => Promise.resolve(hexOf(JSON.stringify([args.entrypoint, args.json]))),
    invoke: (args) => {
      calls.push(`invoke:${args.entrypoint}`);
      block(args.blockHash);
      const [entrypoint, json] = JSON.parse(textOf(args.parameterHex)) as [string, unknown];
      let decoded: unknown;
      if (entrypoint === 'agentOf') {
        const agent = world.agents[json as string];
        decoded = agent === undefined ? { None: [] } : agentRecord(json as string, agent);
      } else if (entrypoint === 'getAgentWallet') {
        const wallet = world.agents[json as string]?.wallet ?? null;
        decoded = wallet === null ? { None: [] } : { Some: [wallet] };
      } else if (entrypoint === 'ownerOfKey') {
        const key = keyIdOf((json as { external_key: EncodedKey }).external_key);
        const entry = world.evmKeys[key];
        decoded =
          entry === undefined
            ? { None: [] }
            : { Some: [{ owner: entry.owner, status: { [entry.status ?? 'Active']: [] } }] };
      } else if (entrypoint === 'agentByExternalReference') {
        const key = keyIdOf((json as { kind: { Cis8: [EncodedKey] } }).kind.Cis8[0]);
        const found = Object.entries(world.agents).find(
          ([, a]) =>
            a.externalKey !== undefined && `${a.externalKey.namespace}|${a.externalKey.publicKey}` === key,
        );
        decoded = found === undefined ? { None: [] } : agentRecord(found[0], found[1]);
      } else if (entrypoint === 'getMetadata') {
        const { token_id: token, key } = json as { token_id: string; key: string };
        const value = world.metadata[token]?.[key];
        decoded = value === undefined ? { None: [] } : { Some: [[...Buffer.from(value, 'hex')]] };
      } else {
        throw new ChainReadError('invoke_failed', `the test world does not answer ${entrypoint}`);
      }
      return Promise.resolve(hexOf(JSON.stringify(decoded)));
    },
    decodeReturn: (args) => Promise.resolve(JSON.parse(textOf(args.returnHex)) as unknown),
    accountKeys: (address, blockHash) => {
      calls.push('accountKeys');
      block(blockHash);
      return Promise.resolve(world.keys[address] ?? null);
    },
    tokenInfo: (tokenId, blockHash) => {
      calls.push('tokenInfo');
      block(blockHash);
      const decimals = world.tokens[tokenId];
      return Promise.resolve(decimals === undefined ? null : { tokenId, decimals });
    },
    energyRate: () => Promise.resolve({ numerator: '8960', denominator: '1' }),
    transactionByHash: (hash) => {
      calls.push('transactionByHash');
      return Promise.resolve(world.transactions[hash] ?? null);
    },
  };
}
