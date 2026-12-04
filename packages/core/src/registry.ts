import { ChainReadError } from './chain/pacer.js';
import type { ChainReader } from './chain/reader.js';
import { hexToBytes } from './bytes.js';
import type { ContractId, REGISTRY_STATUSES, ReceiptRead, RegistryAddresses } from './types.js';

/** The Concordium testnet deployment of the CIS-8 key registry and the CIS-8004 agent registry. */
export const TESTNET_REGISTRY: RegistryAddresses = {
  keyRegistry: { index: '12801', subindex: '0' },
  agentRegistry: { index: '12802', subindex: '0' },
};

/** Keys are bound under the bare EVM namespace and looked up in their compressed form. */
export const BINDING_NAMESPACE = 'eip155' as const;
export const BINDING_KEY_TYPE = 'secp256k1-compressed' as const;

export type RegistryStatus = (typeof REGISTRY_STATUSES)[number];

export interface KeyRecord {
  owner: string;
  status: RegistryStatus;
}

export interface AgentRecord {
  tokenId: string;
  owner: string;
  status: RegistryStatus;
  agentWallet: string | null;
  hasExternalReference: boolean;
  revocationReason: string | null;
  revokedAt: string | null;
}

export interface ReadResult<T> {
  read: ReceiptRead;
  record: T | null;
}

export type ReadId = ReceiptRead['id'];
/** The read ids of receipt v2: those of v1, and the metadata read that the owner mandate uses. */
export type ReadIdV2 = ReadId | 'getMetadata' | 'getAgentWallet';

// ---------------------------------------------------------------------------------------------
// Parameters (the JSON form the module schema encodes)

const keyJson = (compressedKeyHex: string, namespace: string = BINDING_NAMESPACE) => ({
  key_type: BINDING_KEY_TYPE,
  namespace,
  public_key: [...hexToBytes(compressedKeyHex)],
});

/**
 * The JSON parameter of a registry read. `namespace` is the one the key is looked up under (default: the legacy bare
 * `eip155`, which receipt v1 always used).
 */
export function expectedParameterJson(
  id: ReadIdV2,
  args: {
    registry: RegistryAddresses;
    publicKey?: string;
    token?: string;
    namespace?: string;
    /** The metadata key, for getMetadata. */
    key?: string;
  },
): unknown {
  switch (id) {
    case 'getMetadata':
      if (args.token === undefined || args.key === undefined) throw new Error('token and key are required');
      return { token_id: args.token, key: args.key };
    case 'ownerOfKey':
      if (args.publicKey === undefined) throw new Error('publicKey is required');
      return { external_key: keyJson(args.publicKey, args.namespace) };
    case 'agentByExternalReference':
      if (args.publicKey === undefined) throw new Error('publicKey is required');
      return {
        contract_address: {
          index: Number(args.registry.keyRegistry.index),
          subindex: Number(args.registry.keyRegistry.subindex),
        },
        kind: { Cis8: [keyJson(args.publicKey, args.namespace)] },
      };
    case 'agentOf':
    case 'getAgentWallet':
      if (args.token === undefined) throw new Error('token is required');
      return args.token;
  }
}

export const READ_TARGETS: Record<
  ReadIdV2,
  { contractName: 'CIS-8' | 'CIS-8004'; entrypoint: string; which: keyof RegistryAddresses }
> = {
  getMetadata: { contractName: 'CIS-8004', entrypoint: 'getMetadata', which: 'agentRegistry' },
  getAgentWallet: { contractName: 'CIS-8004', entrypoint: 'getAgentWallet', which: 'agentRegistry' },
  ownerOfKey: { contractName: 'CIS-8', entrypoint: 'ownerOfKey', which: 'keyRegistry' },
  agentByExternalReference: {
    contractName: 'CIS-8004',
    entrypoint: 'agentByExternalReference',
    which: 'agentRegistry',
  },
  agentOf: { contractName: 'CIS-8004', entrypoint: 'agentOf', which: 'agentRegistry' },
};

// ---------------------------------------------------------------------------------------------
// Parsing the decoded return values. Any unexpected shape fails closed.

const unexpected = (what: string): ChainReadError =>
  new ChainReadError('unexpected_shape', `unexpected ${what} in a registry response`);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Unwraps the SDK's JSON form of a Rust Option: {"None": []} or {"Some": [value]}. */
export function unwrapOption(decoded: unknown): unknown | null {
  if (!isRecord(decoded)) throw unexpected('option');
  if ('None' in decoded) return null;
  const some = decoded['Some'];
  if (Array.isArray(some) && some.length === 1) return some[0];
  throw unexpected('option');
}

function statusOf(value: unknown): RegistryStatus {
  if (isRecord(value)) {
    if ('Active' in value) return 'Active';
    if ('Revoked' in value) return 'Revoked';
  }
  throw unexpected('status');
}

function stringField(record: Record<string, unknown>, key: string): string {
  const v = record[key];
  if (typeof v !== 'string') throw unexpected(`field ${key}`);
  return v;
}

function optionalString(record: Record<string, unknown>, key: string): string | null {
  const v = unwrapOption(record[key]);
  if (v === null) return null;
  if (typeof v !== 'string') throw unexpected(`field ${key}`);
  return v;
}

export function parseKeyRecord(decoded: unknown): KeyRecord | null {
  const inner = unwrapOption(decoded);
  if (inner === null) return null;
  if (!isRecord(inner)) throw unexpected('key record');
  return { owner: stringField(inner, 'owner'), status: statusOf(inner['status']) };
}

export function parseAgentRecord(decoded: unknown): AgentRecord | null {
  const inner = unwrapOption(decoded);
  if (inner === null) return null;
  if (!isRecord(inner)) throw unexpected('agent record');
  return {
    tokenId: stringField(inner, 'token_id'),
    owner: stringField(inner, 'owner_account'),
    status: statusOf(inner['status']),
    agentWallet: optionalString(inner, 'agent_wallet'),
    hasExternalReference: unwrapOption(inner['external_reference']) !== null,
    revocationReason: optionalString(inner, 'revocation_reason'),
    revokedAt: optionalString(inner, 'revoked_at'),
  };
}

// ---------------------------------------------------------------------------------------------
// Reads

async function readAt<I extends ReadIdV2>(
  reader: ChainReader,
  registry: RegistryAddresses,
  id: I,
  blockHash: string,
  args: { publicKey?: string; token?: string; namespace?: string; key?: string },
): Promise<{ read: Omit<ReceiptRead, 'id'> & { id: I }; decoded: unknown }> {
  const target = READ_TARGETS[id];
  const contract: ContractId = registry[target.which];
  const moduleRef = await reader.moduleRefAt(contract, blockHash);
  const parameterHex = await reader.encodeParameter({
    moduleRef,
    contractName: target.contractName,
    entrypoint: target.entrypoint,
    blockHash,
    json: expectedParameterJson(id, { registry, ...args }),
  });
  const returnHex = await reader.invoke({
    contract,
    contractName: target.contractName,
    entrypoint: target.entrypoint,
    parameterHex,
    blockHash,
  });
  const decoded = await reader.decodeReturn({
    moduleRef,
    contractName: target.contractName,
    entrypoint: target.entrypoint,
    blockHash,
    returnHex,
  });
  return {
    read: {
      id,
      contract,
      contractName: target.contractName,
      entrypoint: target.entrypoint,
      moduleRef,
      parameterHex,
      returnHex,
    },
    decoded,
  };
}

export async function readOwnerOfKey(
  reader: ChainReader,
  registry: RegistryAddresses,
  publicKey: string,
  blockHash: string,
  namespace?: string,
): Promise<ReadResult<KeyRecord>> {
  const { read, decoded } = await readAt(reader, registry, 'ownerOfKey', blockHash, {
    publicKey,
    ...(namespace !== undefined ? { namespace } : {}),
  });
  return { read, record: parseKeyRecord(decoded) };
}

export async function readAgentByExternalReference(
  reader: ChainReader,
  registry: RegistryAddresses,
  publicKey: string,
  blockHash: string,
  namespace?: string,
): Promise<ReadResult<AgentRecord>> {
  const { read, decoded } = await readAt(reader, registry, 'agentByExternalReference', blockHash, {
    publicKey,
    ...(namespace !== undefined ? { namespace } : {}),
  });
  return { read, record: parseAgentRecord(decoded) };
}

/** An agent record with the card URI and the on-chain card hash, which receipt v2 records. */
export interface AgentRecordExt extends AgentRecord {
  agentUri: string | null;
  /** Lowercase hex of the 32-byte hash, or null. */
  metadataHash: string | null;
}

/** parseAgentRecord plus agent_uri and metadata_hash. Any unexpected shape fails closed, like the v1 parser. */
export function parseAgentRecordExt(decoded: unknown): AgentRecordExt | null {
  const base = parseAgentRecord(decoded);
  if (base === null) return null;
  const inner = unwrapOption(decoded);
  if (!isRecord(inner)) throw unexpected('agent record');
  const uri = optionalString(inner, 'agent_uri');
  const hashOption = unwrapOption(inner['metadata_hash']);
  let metadataHash: string | null = null;
  if (hashOption !== null) {
    if (!Array.isArray(hashOption) || hashOption.length !== 32) throw unexpected('field metadata_hash');
    const bytes = hashOption.map(byteOf);
    if (bytes.some((b) => b === null)) throw unexpected('field metadata_hash');
    metadataHash = (bytes as number[]).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return { ...base, agentUri: uri, metadataHash };
}

/**
 * One byte of a decoded byte array, or null when the value is not a whole number from 0 to 255. The SDK decodes the
 * bytes of a [u8; N] as BigInts (observed on testnet agents on 2026-12-03). A recorded fixture holds the same value as a
 * decimal string, because JSON has no BigInt, and a plain number is accepted too. Anything else is not a byte.
 */
function byteOf(value: unknown): number | null {
  let n: number;
  if (typeof value === 'bigint') {
    if (value < 0n || value > 255n) return null;
    n = Number(value);
  } else if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string' && /^(0|[1-9][0-9]{0,2})$/.test(value)) {
    n = Number(value);
  } else return null;
  return Number.isInteger(n) && n >= 0 && n <= 255 ? n : null;
}

export async function readAgentByExternalReferenceExt(
  reader: ChainReader,
  registry: RegistryAddresses,
  publicKey: string,
  blockHash: string,
  namespace?: string,
): Promise<ReadResult<AgentRecordExt>> {
  const { read, decoded } = await readAt(reader, registry, 'agentByExternalReference', blockHash, {
    publicKey,
    ...(namespace !== undefined ? { namespace } : {}),
  });
  return { read, record: parseAgentRecordExt(decoded) };
}

/**
 * One metadata entry of an agent. `valueHex` is the lowercase hex of the stored bytes, or null when the agent has no
 * entry under that key. An entry that exists and is empty is "" (the registry accepts an empty value and has no way to
 * remove an entry, so an empty value is how an entry is cleared).
 */
export interface MetadataRecord {
  valueHex: string | null;
}

/** The longest value the registry stores with a key: 486 bytes in all, key included (observed on testnet). */
export const MAX_METADATA_BYTES = 486;

/**
 * Parses the decoded return of getMetadata: {None: []} or {Some: [[bytes]]}. The SDK decodes each byte as a BigInt, a
 * recorded fixture holds it as a decimal string. Any other shape, or more bytes than a value can hold, fails closed.
 */
export function parseMetadataRecord(decoded: unknown): MetadataRecord {
  const inner = unwrapOption(decoded);
  if (inner === null) return { valueHex: null };
  if (!Array.isArray(inner) || inner.length > MAX_METADATA_BYTES) throw unexpected('metadata value');
  const bytes = inner.map(byteOf);
  if (bytes.some((b) => b === null)) throw unexpected('metadata value');
  return { valueHex: (bytes as number[]).map((b) => b.toString(16).padStart(2, '0')).join('') };
}

/** getMetadata(token, key) at a block. */
export async function readMetadata(
  reader: ChainReader,
  registry: RegistryAddresses,
  token: string,
  key: string,
  blockHash: string,
): Promise<{ read: Omit<ReceiptRead, 'id'> & { id: 'getMetadata' }; record: MetadataRecord }> {
  const { read, decoded } = await readAt(reader, registry, 'getMetadata', blockHash, { token, key });
  return { read, record: parseMetadataRecord(decoded) };
}

/** agentOf, with the card URI and the on-chain card hash. */
export async function readAgentOfExt(
  reader: ChainReader,
  registry: RegistryAddresses,
  token: string,
  blockHash: string,
): Promise<ReadResult<AgentRecordExt>> {
  const { read, decoded } = await readAt(reader, registry, 'agentOf', blockHash, { token });
  return { read, record: parseAgentRecordExt(decoded) };
}

/** The key an agent stands behind: its CIS-8 external reference. */
export interface ExternalKeyRecord {
  /** The CIS-8 registry that holds the binding. */
  contract: { index: string; subindex: string };
  keyType: string;
  namespace: string;
  /** The key as the registry stores it, lowercase hex without 0x. */
  publicKey: string;
}

/**
 * The external reference of a decoded agent record: null when the agent has none, or when it is not a CIS-8 key (another kind of
 * reference is not something this software reads). A shape it does not expect fails closed.
 */
export function parseExternalKey(decoded: unknown): ExternalKeyRecord | null {
  const inner = unwrapOption(decoded);
  if (inner === null) return null;
  if (!isRecord(inner)) throw unexpected('agent record');
  const reference = unwrapOption(inner['external_reference']);
  if (reference === null) return null;
  if (!isRecord(reference)) throw unexpected('external reference');
  const kind = reference['kind'];
  if (!isRecord(kind)) throw unexpected('external reference kind');
  const cis8 = kind['Cis8'];
  if (!Array.isArray(cis8)) return null;
  const key = cis8[0];
  if (cis8.length !== 1 || !isRecord(key)) throw unexpected('CIS-8 reference');
  const contract = reference['contract_address'];
  const bytes = key['public_key'];
  if (
    !isRecord(contract) ||
    typeof key['key_type'] !== 'string' ||
    typeof key['namespace'] !== 'string' ||
    !Array.isArray(bytes) ||
    bytes.length > 80
  )
    throw unexpected('CIS-8 reference fields');
  const digits = bytes.map((b) => Number(b));
  if (digits.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) throw unexpected('CIS-8 reference key');
  return {
    contract: { index: String(contract['index']), subindex: String(contract['subindex']) },
    keyType: key['key_type'],
    namespace: key['namespace'],
    publicKey: digits.map((b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

/** agentOf with the card URI and hash and the key the agent stands behind. */
export async function readAgentOfWithKey(
  reader: ChainReader,
  registry: RegistryAddresses,
  token: string,
  blockHash: string,
): Promise<ReadResult<AgentRecordExt> & { externalKey: ExternalKeyRecord | null }> {
  const { read, decoded } = await readAt(reader, registry, 'agentOf', blockHash, { token });
  return { read, record: parseAgentRecordExt(decoded), externalKey: parseExternalKey(decoded) };
}

export async function readAgentOf(
  reader: ChainReader,
  registry: RegistryAddresses,
  token: string,
  blockHash: string,
): Promise<ReadResult<AgentRecord>> {
  const { read, decoded } = await readAt(reader, registry, 'agentOf', blockHash, { token });
  return { read, record: parseAgentRecord(decoded) };
}

/** What getAgentWallet returns: the account registered as the agent's wallet, or null when it has none. */
export interface AgentWalletRecord {
  wallet: string | null;
}

/** Parses the decoded return of getAgentWallet: an account address, or an Option of one. Any other shape fails closed. */
export function parseAgentWallet(decoded: unknown): AgentWalletRecord {
  if (typeof decoded === 'string') return { wallet: decoded };
  const inner = unwrapOption(decoded);
  if (inner === null) return { wallet: null };
  if (typeof inner !== 'string') throw unexpected('agent wallet');
  return { wallet: inner };
}

/** getAgentWallet(token) at a block: the registered wallet of the agent, which a native payment's sender must be. */
export async function readAgentWallet(
  reader: ChainReader,
  registry: RegistryAddresses,
  token: string,
  blockHash: string,
): Promise<{ read: Omit<ReceiptRead, 'id'> & { id: 'getAgentWallet' }; record: AgentWalletRecord }> {
  const { read, decoded } = await readAt(reader, registry, 'getAgentWallet', blockHash, { token });
  return { read, record: parseAgentWallet(decoded) };
}

// ---------------------------------------------------------------------------------------------
// Networks and warm-up

/** The genesis hash of the Concordium testnet, which the registries above are deployed on. */
export const TESTNET_GENESIS_HASH = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

/**
 * The networks this build trusts, each with its genesis hash and registries. A network that is not listed here has no
 * trusted registry, so nothing can be bound or resolved on it. There is no mainnet deployment of the registries.
 */
export const NETWORKS = {
  testnet: { genesisHash: TESTNET_GENESIS_HASH, registry: TESTNET_REGISTRY },
} as const satisfies Record<string, { genesisHash: string; registry: RegistryAddresses }>;

export type NetworkName = keyof typeof NETWORKS;

/** A well-formed compressed secp256k1 key (the curve's generator point). Nothing is ever bound to it. */
const WARM_KEY = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';

/**
 * Makes the first real read cheap. It reads, for both registries, exactly what a resolution reads: the genesis hash,
 * the finalized block, each contract's module reference, the module schema (which the reader keeps), and one full
 * parameter-encode, invoke and decode round trip. The answers are discarded. It only reads, and a failure is thrown for
 * the caller to log: warming is a speed-up, never a requirement for correctness.
 */
export async function warmRegistryReads(
  reader: ChainReader,
  registry: RegistryAddresses,
): Promise<{ block: { hash: string; height: string }; ms: number }> {
  const started = performance.now();
  await reader.genesisHash();
  const block = await reader.finalizedBlock();
  await Promise.all([
    readOwnerOfKey(reader, registry, WARM_KEY, block.hash),
    readAgentByExternalReference(reader, registry, WARM_KEY, block.hash),
  ]);
  return { block: { hash: block.hash, height: block.height }, ms: Math.round(performance.now() - started) };
}
