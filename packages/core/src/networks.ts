import type { EndpointConfig } from './chain/failover-reader.js';
import { TESTNET_GENESIS_HASH, TESTNET_REGISTRY } from './registry.js';
import type { RegistryAddresses } from './types.js';

/** The genesis hash of the Concordium mainnet. Read from grpc.mainnet.concordium.software on 2026-12-02. */
export const MAINNET_GENESIS_HASH = '9dd9ca4d19e9393877d2c44b70f89acbfc0883c2243e5eeaecc0d1cd0503f478';

/** The mainnet deployment of the CIS-8 key registry (10081) and the CIS-8004 agent registry (10082). Reads only. */
export const MAINNET_REGISTRY: RegistryAddresses = {
  keyRegistry: { index: '10081', subindex: '0' },
  agentRegistry: { index: '10082', subindex: '0' },
};

/** One module reference a gate or a verifier trusts, with where the reference came from. */
export interface TrustedModule {
  /** The full module reference, 64 lowercase hex characters. */
  moduleRef: string;
  /** A short note on where the reference came from. Reviewed by a person, never parsed. */
  note: string;
}

/** The modules trusted to run one network's registries, by registry. */
export interface TrustedModules {
  keyRegistry: TrustedModule[];
  agentRegistry: TrustedModule[];
}

export type RegistryRole = keyof TrustedModules;

const CIS8_MODULE = '3236c12fade1b559935906df2e0e43a372234eac5d40599d6e6cb12cdd6b9afd';
const CIS8004_MODULE = '0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb';

const trustedFor = (index: { key: string; agent: string }, node: string): TrustedModules => ({
  keyRegistry: [
    {
      moduleRef: CIS8_MODULE,
      note: `The CIS-8 module that instance ${index.key} ran on 2026-12-02, read in full from ${node} (the first investigation saw the same reference on testnet and mainnet).`,
    },
  ],
  agentRegistry: [
    {
      moduleRef: CIS8004_MODULE,
      note: `The CIS-8004 module that instance ${index.agent} ran on 2026-12-02, read in full from ${node} (the first investigation saw the same reference on testnet and mainnet).`,
    },
  ],
});

export type ConfiguredNetworkName = 'testnet' | 'mainnet';

export interface NetworkConfig {
  name: ConfiguredNetworkName;
  genesisHash: string;
  registry: RegistryAddresses;
  trustedModules: TrustedModules;
  /**
   * The endpoints used by default, in order. Only TLS endpoints are listed: a plaintext endpoint is never a default,
   * because it needs allowPlaintext to be set on purpose.
   */
  endpoints: EndpointConfig[];
  /** A plaintext endpoint that answered gRPC and gRPC-web on 2026-12-02, offered as an opt-in failover. */
  plaintextFailover: EndpointConfig[];
  /**
   * The protocol-level token ids that were read from this network and are allowed here (besides CCD itself). A token id outside this
   * list, in a receipt or a report, is text from the outside: the MCP server returns only these (and CCD) as plain values.
   */
  protocolTokens: readonly string[];
}

/**
 * The networks this build can read, each with its registries, trusted modules and default endpoints. The binding
 * commands use the narrower NETWORKS table in registry.ts, which has no mainnet because nothing is ever bound there.
 */
export const NETWORK_CONFIGS: Record<ConfiguredNetworkName, NetworkConfig> = {
  testnet: {
    name: 'testnet',
    genesisHash: TESTNET_GENESIS_HASH,
    registry: TESTNET_REGISTRY,
    trustedModules: trustedFor({ key: '12801', agent: '12802' }, 'grpc.testnet.concordium.com:20000'),
    endpoints: [{ host: 'grpc.testnet.concordium.com', port: 20000, transport: 'tls' }],
    plaintextFailover: [{ host: 'node.testnet.concordium.com', port: 20000, transport: 'plaintext' }],
    // EUDemo: the protocol-level demo token of the testnet (6 decimals, faucet with an allow list), read on 2026-12-03
    protocolTokens: ['EUDemo'],
  },
  mainnet: {
    name: 'mainnet',
    genesisHash: MAINNET_GENESIS_HASH,
    registry: MAINNET_REGISTRY,
    trustedModules: trustedFor({ key: '10081', agent: '10082' }, 'grpc.mainnet.concordium.software:20000'),
    endpoints: [{ host: 'grpc.mainnet.concordium.software', port: 20000, transport: 'tls' }],
    plaintextFailover: [],
    // none has been read from the mainnet and configured here: a token id on mainnet is text from the outside until one is
    protocolTokens: [],
  },
};

/** The names of the networks this build can read. */
export const CONFIGURED_NETWORK_NAMES = Object.keys(NETWORK_CONFIGS) as ConfiguredNetworkName[];

/**
 * The EVM chain a network's keys are most likely bound under (Base Sepolia for the testnet, Ethereum for the mainnet). It decides the
 * default accept namespaces (that chain, then the legacy eip155) for a key read. One table, used by the link check, the CLI and the
 * MCP server.
 */
export const DEFAULT_EVM_CHAIN: Readonly<Record<ConfiguredNetworkName, string>> = {
  testnet: '84532',
  mainnet: '1',
};

/** The configured network with this genesis hash, or undefined for a chain this build has no trusted modules for. */
export function networkByGenesis(genesisHash: string): NetworkConfig | undefined {
  return Object.values(NETWORK_CONFIGS).find((n) => n.genesisHash === genesisHash);
}

const MODULE_REF = /^[0-9a-f]{64}$/;

/**
 * Validates a trusted module set read from a file or a config (for example AA_TRUSTED_MODULES_FILE). Each registry
 * holds a list of entries with a module reference and a note. An empty list is valid: it trusts nothing for that registry.
 */
export function parseTrustedModules(input: unknown): TrustedModules {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    throw new Error('trusted modules must be an object');
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record))
    if (key !== 'keyRegistry' && key !== 'agentRegistry')
      throw new Error(`trusted modules has an unknown property ${key.slice(0, 40)}`);
  const list = (value: unknown, name: string): TrustedModule[] => {
    if (!Array.isArray(value) || value.length > 16)
      throw new Error(`${name} must be an array of at most 16 entries`);
    return value.map((entry: unknown, i) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
        throw new Error(`${name}[${i}] must be an object`);
      const e = entry as Record<string, unknown>;
      for (const key of Object.keys(e))
        if (key !== 'moduleRef' && key !== 'note') throw new Error(`${name}[${i}] has an unknown property`);
      if (typeof e['moduleRef'] !== 'string' || !MODULE_REF.test(e['moduleRef']))
        throw new Error(`${name}[${i}].moduleRef must be 64 lowercase hex characters`);
      if (typeof e['note'] !== 'string' || e['note'].length === 0 || e['note'].length > 400)
        throw new Error(`${name}[${i}].note must say where the reference came from (1 to 400 characters)`);
      return { moduleRef: e['moduleRef'], note: e['note'] };
    });
  };
  return {
    keyRegistry: list(record['keyRegistry'], 'keyRegistry'),
    agentRegistry: list(record['agentRegistry'], 'agentRegistry'),
  };
}

/** Whether a module reference is in the trusted set for a registry. */
export function isTrustedModule(trusted: TrustedModules, registry: RegistryRole, moduleRef: string): boolean {
  return trusted[registry].some((m) => m.moduleRef === moduleRef);
}
