// The binding proof v1 file format, and an independent checker for it. A request file says what is to be bound; a
// proof file is a request plus the agent key's EIP-191 signature over the CIS-8 canonical bytes built from it.
// Everything here is a pure function over structured fields: nothing reads a file, a chain or an environment, and
// nothing here ever holds a private key (signing is done by a signer the caller passes in).
//
// Published contract: spec/binding-proof-v1.schema.json and spec/vectors/binding-proof-v1.vectors.json.
//
// What a signature covers: the account, the registry, the genesis hash, the namespace, the key and the scheme (the
// CIS-8 canonical bytes). It does NOT cover `label` or `createdAt`, which are for the owner's eyes only. Anyone who
// holds a proof can change them without invalidating it, so no decision may ever rest on them.

import { AccountAddress } from '@concordium/web-sdk';
import { getAddress, hashMessage, isAddress, recoverPublicKey, sha256 } from 'viem';
import { publicKeyToAddress } from 'viem/accounts';
import {
  BINDING_NAMESPACE,
  BINDING_PROOF_SCHEME,
  canonicalBindingMessage,
  isBindingNamespace,
  type BindingRequest,
  type ContractAddress,
} from './message.js';

/**
 * The first version of the file format. A v1 file names the legacy bare namespace `eip155` and nothing else.
 * Version 2 has the same fields and the same byte layout and also allows `eip155:<chainId>`, so a v1 file is valid
 * under v2 rules. New files are written as version 2.
 */
export const BINDING_PROOF_VERSION = 1;
export const BINDING_PROOF_VERSION_V2 = 2;
export const LABEL_MAX_CHARS = 80;
/** A request or proof file is small. Readers should refuse a file above this size before parsing it. */
export const BINDING_FILE_MAX_BYTES = 16_384;

/** What the owner is asked to approve, as it travels in a file. Contract indexes are decimal strings. */
export interface BindingRequestFile {
  v: 1 | 2;
  /** The Concordium account that will own the key (base58). */
  concordiumAccount: string;
  /** The genesis hash of the chain, 64 lowercase hex characters. */
  genesisHash: string;
  keyRegistry: ContractAddress;
  /** `eip155:<chainId>`, or the legacy bare `eip155` (the only value a v1 file may hold). */
  namespace: string;
  scheme: typeof BINDING_PROOF_SCHEME;
  /** For the owner's benefit. Not signed. */
  label: string;
  /** UTC time the request was made, as YYYY-MM-DDTHH:MM:SSZ. Not signed. */
  createdAt: string;
}

export interface BindingProofFile {
  v: 1 | 2;
  request: BindingRequestFile;
  /** The agent's uncompressed secp256k1 public key, 130 lowercase hex characters (0x04 prefix, no 0x). */
  publicKey: string;
  /** The agent's EVM address. */
  address: string;
  /** The 65-byte r, s, v signature (v is 27 or 28) as 0x and 130 hex characters. */
  signature: string;
  /** The canonical bytes that were signed, lowercase hex. A convenience: checkers recompute it and compare. */
  canonicalHex: string;
  /** sha256 of the canonical bytes, lowercase hex. A convenience: checkers recompute it and compare. */
  sha256: string;
}

export class BindingFormatError extends Error {}

const HEX64 = /^[0-9a-f]{64}$/;
const UINT = /^(0|[1-9][0-9]{0,19})$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const PUBLIC_KEY = /^04[0-9a-f]{128}$/;
const SIGNATURE = /^0x[0-9a-f]{128}(?:1b|1c)$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const CANONICAL_HEX = /^(?:[0-9a-f]{2}){1,1024}$/;
// control characters, line and paragraph separators, and bidirectional or invisible formatting characters
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const U64_LIMIT = 1n << 64n;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Rejects a missing key, an extra key or a non-object, and returns the object. */
function exactObject(value: unknown, keys: readonly string[], where: string): Record<string, unknown> {
  if (!isObject(value)) throw new BindingFormatError(`${where} must be a JSON object`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new BindingFormatError(`${where} has an unexpected field`);
  }
  for (const key of keys) {
    if (!(key in value)) throw new BindingFormatError(`${where} is missing the field ${key}`);
  }
  return value;
}

function stringField(o: Record<string, unknown>, key: string, pattern: RegExp, where: string): string {
  const value = o[key];
  if (typeof value !== 'string' || !pattern.test(value))
    throw new BindingFormatError(`${where}.${key} is not in the expected form`);
  return value;
}

function contractField(value: unknown, where: string): ContractAddress {
  const o = exactObject(value, ['index', 'subindex'], where);
  const index = stringField(o, 'index', UINT, where);
  const subindex = stringField(o, 'subindex', UINT, where);
  if (BigInt(index) >= U64_LIMIT || BigInt(subindex) >= U64_LIMIT)
    throw new BindingFormatError(`${where} holds a number that does not fit in 64 bits`);
  return { index, subindex };
}

/** Whether a string is a valid label: 1 to 80 characters, with no control, separator or invisible formatting characters. */
export function isSafeLabel(label: string): boolean {
  return (
    label.length > 0 &&
    [...label].length <= LABEL_MAX_CHARS &&
    label.trim() === label &&
    !UNSAFE_TEXT.test(label)
  );
}

/** Whether a string is a Concordium account address in its canonical base58 form. */
export function isAccountAddress(text: string): boolean {
  try {
    return AccountAddress.fromBase58(text).address === text;
  } catch {
    return false;
  }
}

/** Parses a request file strictly: every field, no others, every field in its exact form. */
export function parseBindingRequestFile(value: unknown): BindingRequestFile {
  const where = 'the request';
  const o = exactObject(
    value,
    ['v', 'concordiumAccount', 'genesisHash', 'keyRegistry', 'namespace', 'scheme', 'label', 'createdAt'],
    where,
  );
  const version = o['v'];
  if (version !== BINDING_PROOF_VERSION && version !== BINDING_PROOF_VERSION_V2)
    throw new BindingFormatError('the request version must be 1 or 2');
  const concordiumAccount = o['concordiumAccount'];
  if (typeof concordiumAccount !== 'string' || !isAccountAddress(concordiumAccount))
    throw new BindingFormatError('the request.concordiumAccount is not a valid Concordium account address');
  const genesisHash = stringField(o, 'genesisHash', HEX64, where);
  const keyRegistry = contractField(o['keyRegistry'], 'the request.keyRegistry');
  const namespace = o['namespace'];
  if (version === BINDING_PROOF_VERSION) {
    if (namespace !== BINDING_NAMESPACE)
      throw new BindingFormatError(`a version 1 request.namespace must be "${BINDING_NAMESPACE}"`);
  } else if (typeof namespace !== 'string' || !isBindingNamespace(namespace)) {
    throw new BindingFormatError('the request.namespace must be "eip155" or "eip155:<chainId>"');
  }
  if (o['scheme'] !== BINDING_PROOF_SCHEME)
    throw new BindingFormatError(`the request.scheme must be "${BINDING_PROOF_SCHEME}"`);
  const label = o['label'];
  if (typeof label !== 'string' || !isSafeLabel(label))
    throw new BindingFormatError(
      `the request.label must be 1 to ${LABEL_MAX_CHARS} plain characters with no control or invisible characters`,
    );
  const createdAt = stringField(o, 'createdAt', TIME, where);
  if (
    Number.isNaN(Date.parse(createdAt)) ||
    new Date(createdAt).toISOString() !== createdAt.replace('Z', '.000Z')
  )
    throw new BindingFormatError('the request.createdAt is not a real UTC time');
  return {
    v: version,
    concordiumAccount,
    genesisHash,
    keyRegistry,
    namespace: namespace as string,
    scheme: BINDING_PROOF_SCHEME,
    label,
    createdAt,
  };
}

/** Parses a proof file strictly, including its embedded request. */
export function parseBindingProofFile(value: unknown): BindingProofFile {
  const o = exactObject(
    value,
    ['v', 'request', 'publicKey', 'address', 'signature', 'canonicalHex', 'sha256'],
    'the proof',
  );
  if (o['v'] !== BINDING_PROOF_VERSION && o['v'] !== BINDING_PROOF_VERSION_V2)
    throw new BindingFormatError('the proof version must be 1 or 2');
  const request = parseBindingRequestFile(o['request']);
  if (request.v !== o['v'])
    throw new BindingFormatError('the proof and its request must have the same version');
  return {
    v: request.v,
    request,
    publicKey: stringField(o, 'publicKey', PUBLIC_KEY, 'the proof'),
    address: stringField(o, 'address', ADDRESS, 'the proof'),
    signature: stringField(o, 'signature', SIGNATURE, 'the proof'),
    canonicalHex: stringField(o, 'canonicalHex', CANONICAL_HEX, 'the proof'),
    sha256: stringField(o, 'sha256', HEX64, 'the proof'),
  };
}

export function buildBindingRequestFile(input: {
  concordiumAccount: string;
  genesisHash: string;
  keyRegistry: ContractAddress;
  label: string;
  createdAt: string;
  /** `eip155:<chainId>` (the form new bindings use) or the legacy bare `eip155`. */
  namespace: string;
  /** The file format version. Default 2. Version 1 files can only hold the legacy namespace. */
  version?: 1 | 2;
}): BindingRequestFile {
  return parseBindingRequestFile({
    v: input.version ?? BINDING_PROOF_VERSION_V2,
    concordiumAccount: input.concordiumAccount,
    genesisHash: input.genesisHash,
    keyRegistry: { index: input.keyRegistry.index, subindex: input.keyRegistry.subindex },
    namespace: input.namespace,
    scheme: BINDING_PROOF_SCHEME,
    label: input.label,
    createdAt: input.createdAt,
  });
}

const hexToBytes = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** The structured request the canonical bytes are built from. Needs the key, which a request file does not carry. */
export function toBindingRequest(file: BindingRequestFile, publicKeyHex: string): BindingRequest {
  if (!PUBLIC_KEY.test(publicKeyHex))
    throw new BindingFormatError('the public key must be 130 lowercase hex characters starting with 04');
  return {
    account: file.concordiumAccount,
    keyRegistry: file.keyRegistry,
    genesisHash: file.genesisHash,
    publicKey: hexToBytes(publicKeyHex),
    namespace: file.namespace,
  };
}

/** The bytes the agent key will sign, built here from structured fields. */
export function canonicalBytesFor(file: BindingRequestFile, publicKeyHex: string): Uint8Array {
  return canonicalBindingMessage(toBindingRequest(file, publicKeyHex));
}

export function canonicalSha256(canonical: Uint8Array): string {
  return sha256(canonical, 'hex').slice(2);
}

/** What a signer must offer. A viem local account fits. The private key stays inside it. */
export interface BindingSigner {
  address: string;
  /** The uncompressed public key as 0x and 130 hex characters. */
  publicKey: string;
  signMessage(args: { message: { raw: `0x${string}` } }): Promise<`0x${string}`>;
}

/** Signs a request with the agent key, over canonical bytes that this function builds itself. */
export async function signBindingRequest(
  request: BindingRequestFile,
  signer: BindingSigner,
): Promise<BindingProofFile> {
  const file = parseBindingRequestFile(request);
  const publicKey = signer.publicKey.toLowerCase().replace(/^0x/, '');
  const canonical = canonicalBytesFor(file, publicKey);
  const signature = (
    await signer.signMessage({ message: { raw: `0x${bytesToHex(canonical)}` } })
  ).toLowerCase();
  return parseBindingProofFile({
    v: file.v,
    request: file,
    publicKey,
    address: getAddress(signer.address),
    signature,
    canonicalHex: bytesToHex(canonical),
    sha256: canonicalSha256(canonical),
  });
}

export type ProofCheckResult = 'pass' | 'fail' | 'skip' | 'warn';

export interface ProofCheck {
  name: string;
  result: ProofCheckResult;
  detail: string;
}

export interface ProofExpectations {
  /** The genesis hash of the network the proof must be for. */
  genesisHash: string;
  /** The key registry the proof must name. */
  keyRegistry: ContractAddress;
  /** If given, the Concordium account the proof must name. */
  account?: string;
  /** If given, the namespace the proof must name. Without it any valid namespace passes, the legacy one noted. */
  namespace?: string;
}

const same = (a: ContractAddress, b: ContractAddress): boolean =>
  BigInt(a.index) === BigInt(b.index) && BigInt(a.subindex) === BigInt(b.subindex);

/**
 * Checks a proof against nothing but its own fields and what the checker already trusts: recomputes the canonical
 * bytes, their sha256, the key the signature recovers to and the address, and compares the network, the registry and
 * the namespace and scheme with what is expected. A declared value is never trusted. It never throws on bad input: a
 * file that is not a proof yields one failed check named `format`.
 */
export async function checkBindingProof(value: unknown, expect: ProofExpectations): Promise<ProofCheck[]> {
  let proof: BindingProofFile;
  try {
    proof = parseBindingProofFile(value);
  } catch (error) {
    return [
      {
        name: 'format',
        result: 'fail',
        detail: error instanceof BindingFormatError ? error.message : 'the file is not a binding proof',
      },
    ];
  }
  const checks: ProofCheck[] = [];
  const add = (name: string, ok: boolean, good: string, bad: string): void => {
    checks.push({ name, result: ok ? 'pass' : 'fail', detail: ok ? good : bad });
  };
  const { request } = proof;
  add('format', true, 'all fields present, in form, and no others', '');
  add(
    'network',
    request.genesisHash === expect.genesisHash,
    `the genesis hash is the expected network's`,
    `the genesis hash ${request.genesisHash} is not the expected network's`,
  );
  add(
    'registry',
    same(request.keyRegistry, expect.keyRegistry),
    `the key registry is the trusted one (${expect.keyRegistry.index},${expect.keyRegistry.subindex})`,
    `the key registry ${request.keyRegistry.index},${request.keyRegistry.subindex} is not the trusted ${expect.keyRegistry.index},${expect.keyRegistry.subindex}`,
  );
  const namespaceOk =
    isBindingNamespace(request.namespace) &&
    (expect.namespace === undefined || request.namespace === expect.namespace);
  add(
    'namespace',
    namespaceOk,
    request.namespace === BINDING_NAMESPACE
      ? `namespace is ${BINDING_NAMESPACE} (legacy: new bindings use eip155:<chainId>)`
      : `namespace is ${request.namespace}`,
    expect.namespace !== undefined && isBindingNamespace(request.namespace)
      ? `namespace is ${request.namespace}, not the expected ${expect.namespace}`
      : 'wrong namespace',
  );
  add('scheme', request.scheme === BINDING_PROOF_SCHEME, `scheme is ${BINDING_PROOF_SCHEME}`, 'wrong scheme');
  if (expect.account === undefined) {
    checks.push({
      name: 'account',
      result: 'skip',
      detail: `names ${request.concordiumAccount}; no expected account was given`,
    });
  } else {
    add(
      'account',
      request.concordiumAccount === expect.account,
      `names the expected account ${expect.account}`,
      `names ${request.concordiumAccount}, not the expected ${expect.account}`,
    );
  }

  let canonical: Uint8Array | undefined;
  try {
    canonical = canonicalBytesFor(request, proof.publicKey);
  } catch {
    canonical = undefined;
  }
  if (canonical === undefined) {
    add('canonical', false, '', 'the canonical bytes could not be built from the request and key');
    return checks;
  }
  const canonicalHex = bytesToHex(canonical);
  add(
    'canonical',
    canonicalHex === proof.canonicalHex,
    `the ${canonical.length} canonical bytes recomputed from the fields equal the file's`,
    'the canonical bytes recomputed from the fields differ from the ones in the file',
  );
  add(
    'sha256',
    canonicalSha256(canonical) === proof.sha256,
    "the sha256 of the recomputed bytes equals the file's",
    "the sha256 of the recomputed bytes differs from the file's",
  );

  let recovered: string | undefined;
  const vByte = parseInt(proof.signature.slice(-2), 16);
  if (vByte === 27 || vByte === 28) {
    try {
      recovered = (
        await recoverPublicKey({
          hash: hashMessage({ raw: canonical }),
          signature: proof.signature as `0x${string}`,
        })
      )
        .slice(2)
        .toLowerCase();
    } catch {
      recovered = undefined;
    }
  }
  add(
    'signature',
    recovered === proof.publicKey,
    'the signature over the recomputed bytes recovers to the declared public key',
    recovered === undefined
      ? 'the signature is malformed (v must be 27 or 28) or cannot be recovered'
      : 'the signature over the recomputed bytes recovers to a different key than the declared one',
  );

  let derived: string | undefined;
  try {
    derived = publicKeyToAddress(`0x${proof.publicKey}`);
  } catch {
    derived = undefined;
  }
  const checksumOk =
    !/[a-f]/.test(proof.address.slice(2)) ||
    !/[A-F]/.test(proof.address.slice(2)) ||
    isAddress(proof.address);
  add(
    'address',
    derived !== undefined && derived.toLowerCase() === proof.address.toLowerCase() && checksumOk,
    `the address is the one the public key hashes to (${derived ?? ''})`,
    'the declared address is not the one the public key hashes to (or its checksum is wrong)',
  );
  return checks;
}

export const proofChecksPass = (checks: readonly ProofCheck[]): boolean =>
  checks.every((c) => c.result !== 'fail');
