// Test support: a CONSTRUCTED Concordium chain (the world the payee tests use, with the realistic external reference and card fields
// added to its agent records) and a CONSTRUCTED ERC-8004 registry, for the link check. Nothing here is recorded: the recorded live
// link is replayed in link-live.test.ts.
import { decodeFunctionData, encodeFunctionResult, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bytesToHex, hexToBytes } from '../../src/bytes.js';
import { sha256Hex } from '../../src/canonical-json.js';
import {
  BADGE_EXTENSION_URI,
  badgeCaip19,
  badgeShort,
  contractCaip10,
  type CardFetcher,
} from '../../src/card.js';
import type { ChainReader } from '../../src/chain/reader.js';
import { ERC8004_IDENTITY_REGISTRIES, checkLink, type EvmCaller, type LinkReport } from '../../src/link.js';
import { NETWORK_CONFIGS, type NetworkConfig } from '../../src/networks.js';
import { compressPublicKey } from '../../src/payment.js';
import { throwawayAccount } from './ccd-tx.js';
import { newWorld, nativeReader } from './native-world.js';

export const TOKEN = '6b06000000000000';
export const TOKEN_NUMBER = '1643';
export const NS = 'eip155:84532';
export const REGISTRY = ERC8004_IDENTITY_REGISTRIES['84532']!;
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};
export const network: NetworkConfig = { ...NETWORK_CONFIGS.testnet, trustedModules: MODULES };
export const CARD_URL = 'https://card.example/agent.json';

export const key = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
export const other = privateKeyToAccount(
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
);
export const facilitator = privateKeyToAccount(
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
);
export const owner = throwawayAccount();
export const compressedOf = (a: { publicKey: `0x${string}` }): string =>
  bytesToHex(compressPublicKey(hexToBytes(a.publicKey)));

const GENESIS = network.genesisHash;
export const cisEntry = {
  agentId: Number(TOKEN_NUMBER),
  agentRegistry: contractCaip10(GENESIS, network.registry.agentRegistry),
};
export const ercEntry = (agentId: number | string = 7, registry: string = REGISTRY) => ({
  agentId,
  agentRegistry: `eip155:84532:${registry}`,
});

export const cardOf = (registrations: unknown[]): Record<string, unknown> => ({
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
  name: 'Linked agent',
  description: 'A test agent.',
  version: '1.0.0',
  supportedInterfaces: [],
  capabilities: {
    streaming: false,
    extensions: [
      {
        uri: BADGE_EXTENSION_URI,
        description: 'badge',
        required: false,
        params: { tokenAddress: badgeCaip19(GENESIS, badgeShort(network.registry, TOKEN)) },
      },
    ],
  },
  services: [],
  x402Support: true,
  active: true,
  registrations,
});

export const bytesOf = (doc: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(doc));

export interface Setup {
  /** The registrations of the card the CIS-8004 agent pins. */
  cisCard?: unknown[];
  /** What the ERC-8004 registry holds for agent 7: null for no such agent. */
  erc?: { owner: string; uri: string; wallet: string } | null;
  /** The documents the tokenURI can name, by URL. */
  documents?: Record<string, Uint8Array>;
  agent?: {
    status?: 'Active' | 'Revoked';
    external?: boolean;
    keyOwner?: string;
    /** Another owner's Active binding of the same key under the OTHER default namespace (the legacy eip155): a conflict. */
    conflictOwner?: string;
    /** The key type the agent's registration names, and the key bytes it holds, in place of the real secp256k1 ones. */
    keyType?: string;
    keyBytes?: Uint8Array;
  };
  evmChainId?: number;
  pinnedCardBytes?: Uint8Array;
  /** What the host serves at the card URL from the SECOND request on (the first serves the pinned card). */
  secondFetchBytes?: Uint8Array;
}

/** The block the fake EVM registry is read at: every call must name exactly this hash. */
export const PINNED_HASH = `0x${'ab'.repeat(32)}`;

const ABI = parseAbi([
  'function ownerOf(uint256 agentId) view returns (address)',
  'function tokenURI(uint256 agentId) view returns (string)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
]);

export function build(setup: Setup = {}) {
  const cisBytes = bytesOf(cardOf(setup.cisCard ?? [cisEntry, ercEntry()]));
  const world = newWorld({
    agents: {
      [TOKEN]: {
        owner: owner.address,
        status: setup.agent?.status ?? 'Active',
        wallet: null,
        ...(setup.agent?.external === false
          ? {}
          : { externalKey: { namespace: NS, publicKey: compressedOf(key) } }),
      },
    },
    evmKeys: {
      [`${NS}|${compressedOf(key)}`]: { owner: setup.agent?.keyOwner ?? owner.address },
      ...(setup.agent?.conflictOwner === undefined
        ? {}
        : { [`eip155|${compressedOf(key)}`]: { owner: setup.agent.conflictOwner } }),
    },
  });
  const inner = nativeReader(world);
  const reader: ChainReader = {
    ...inner,
    genesisHash: () => inner.genesisHash(),
    finalizedBlock: () => inner.finalizedBlock(),
    blockInfo: (h) => inner.blockInfo(h),
    moduleRefAt: (c, b) => inner.moduleRefAt(c, b),
    encodeParameter: (a) => inner.encodeParameter(a),
    invoke: (a) => inner.invoke(a),
    // the world's agent records carry no card and a placeholder external reference: give them the real shapes
    decodeReturn: async (a) => {
      const decoded = (await inner.decodeReturn(a)) as { Some?: Record<string, unknown>[] };
      if (a.entrypoint !== 'agentOf' && a.entrypoint !== 'agentByExternalReference') return decoded;
      const record = decoded.Some?.[0];
      if (record === undefined) return decoded;
      const copy = structuredClone(decoded) as { Some: Record<string, unknown>[] };
      const r = copy.Some[0]!;
      if (setup.agent?.external !== false)
        r['external_reference'] = {
          Some: [
            {
              contract_address: network.registry.keyRegistry,
              kind: {
                Cis8: [
                  {
                    key_type: setup.agent?.keyType ?? 'secp256k1-uncompressed',
                    namespace: NS,
                    public_key: [...(setup.agent?.keyBytes ?? hexToBytes(key.publicKey))],
                  },
                ],
              },
            },
          ],
        };
      r['agent_uri'] = { Some: [CARD_URL] };
      const hash = sha256Hex(setup.pinnedCardBytes ?? cisBytes);
      r['metadata_hash'] = { Some: [(hash.match(/../g) ?? []).map((h) => String(parseInt(h, 16)))] };
      return copy;
    },
  };
  const documents: Record<string, Uint8Array> = { [CARD_URL]: cisBytes, ...(setup.documents ?? {}) };
  const fetched: string[] = [];
  const fetchCard: CardFetcher = (url) => {
    fetched.push(url);
    // a host that serves the pinned card to the first request and another document to the second
    const second = url === CARD_URL && fetched.filter((u) => u === CARD_URL).length >= 2;
    const bytes = second && setup.secondFetchBytes !== undefined ? setup.secondFetchBytes : documents[url];
    return Promise.resolve(
      bytes === undefined
        ? { ok: false, error: 'network', detail: 'not served in this test' }
        : { ok: true, bytes, finalUrl: url, redirects: 0 },
    );
  };
  const erc =
    setup.erc === undefined ? { owner: facilitator.address, uri: CARD_URL, wallet: key.address } : setup.erc;
  const evmCalls: string[] = [];
  const evm: EvmCaller = {
    chainId: () => Promise.resolve(setup.evmChainId ?? 84532),
    pinnedBlock: () => Promise.resolve({ number: '4242', hash: PINNED_HASH }),
    call: ({ to, data, blockHash }) => {
      evmCalls.push(`${to}@${blockHash}`);
      if (blockHash !== PINNED_HASH) return Promise.reject(new Error('not the pinned block'));
      const { functionName, args } = decodeFunctionData({ abi: ABI, data: data as `0x${string}` });
      if (erc === null || args?.[0] !== 7n) return Promise.reject(new Error('execution reverted'));
      const value =
        functionName === 'ownerOf' ? erc.owner : functionName === 'tokenURI' ? erc.uri : erc.wallet;
      return Promise.resolve(encodeFunctionResult({ abi: ABI, functionName, result: value } as never));
    },
  };
  return { reader, evm, fetchCard, fetched, evmCalls };
}

export const run = async (
  setup: Setup = {},
): Promise<{ report: LinkReport; evmCalls: string[]; fetched: string[] }> => {
  const b = build(setup);
  const report = await checkLink({
    reader: b.reader,
    network,
    evm: b.evm,
    token: TOKEN,
    fetchCard: b.fetchCard,
    nowUnix: 1_796_300_000,
  });
  return { report, evmCalls: b.evmCalls, fetched: b.fetched };
};

/** Every single way the setup can be changed so that the link no longer holds. */
export const BREAKERS: [string, Setup][] = [
  ['binding conflict under the other namespace', { agent: { conflictOwner: throwawayAccount().address } }],
  ['key type is ed25519', { agent: { keyType: 'ed25519', keyBytes: new Uint8Array(33).fill(2) } }],
  [
    'data uri above the byte cap',
    {
      erc: {
        owner: facilitator.address,
        uri: `data:application/json;base64,${Buffer.alloc(310_000, 0x20).toString('base64')}`,
        wallet: key.address,
      },
    },
  ],
  ['wallet is another key', { erc: { owner: facilitator.address, uri: CARD_URL, wallet: other.address } }],
  [
    'wallet is the owner account',
    { erc: { owner: facilitator.address, uri: CARD_URL, wallet: facilitator.address } },
  ],
  [
    'wallet is the zero address',
    {
      erc: {
        owner: facilitator.address,
        uri: CARD_URL,
        wallet: '0x0000000000000000000000000000000000000000',
      },
    },
  ],
  ['cis card lists no erc agent', { cisCard: [cisEntry] }],
  [
    'cis card lists the erc agent in another registry',
    { cisCard: [cisEntry, { agentId: 7, agentRegistry: `eip155:84532:0x${'11'.repeat(20)}` }] },
  ],
  ['cis card lists another agent id', { cisCard: [cisEntry, ercEntry(8)] }],
  [
    'erc document lists no cis agent',
    {
      erc: { owner: facilitator.address, uri: 'https://x.example/a', wallet: key.address },
      documents: { 'https://x.example/a': bytesOf(cardOf([ercEntry()])) },
    },
  ],
  [
    'erc document is not a card',
    {
      erc: { owner: facilitator.address, uri: 'https://x.example/a', wallet: key.address },
      documents: { 'https://x.example/a': new TextEncoder().encode('<html>') },
    },
  ],
  ['key bound to someone else', { agent: { keyOwner: throwawayAccount().address } }],
  ['agent has no key', { agent: { external: false } }],
  ['agent revoked', { agent: { status: 'Revoked' } }],
  ['card not the pinned one', { pinnedCardBytes: bytesOf({ other: 'card' }) }],
  ['other chain', { evmChainId: 8453 }],
];
