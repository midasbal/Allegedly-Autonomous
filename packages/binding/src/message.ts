// Builds what is needed to bind an EVM key to a Concordium account in the CIS-8 key registry, to register an
// agent that carries that key as its external reference, and to revoke the agent. Everything here is a pure
// function: it signs nothing and sends nothing. The caller supplies the EVM signature and sends the transaction.
//
// The canonical signed message follows CIS-8: https://proposals.concordium.com/CIS/cis-8.html

import { AccountAddress } from '@concordium/web-sdk';

export interface ContractAddress {
  index: string;
  subindex: string;
}

export const BINDING_PROOF_SCHEME = 'ethereum-personal-sign';
/** The bare namespace of the first bindings (binding proof v1). Still valid, now called legacy. */
export const BINDING_NAMESPACE = 'eip155';
const NAMESPACE = /^eip155(:(0|[1-9][0-9]{0,19}))?$/;

/** Whether a string is a namespace a binding proof may name: the legacy `eip155`, or `eip155:<chainId>` (proof v2). */
export function isBindingNamespace(value: string): boolean {
  return NAMESPACE.test(value);
}
/** Keys are registered in their uncompressed form (65 bytes, 0x04 prefix); lookups use the compressed form. */
export const BINDING_REGISTER_KEY_TYPE = 'secp256k1-uncompressed';

const CANONICAL_PREFIX = 'CIS-8/v1/canonical';
const HEX64 = /^[0-9a-f]{64}$/;
const UINT = /^(0|[1-9][0-9]{0,19})$/;

export interface BindingRequest {
  /** The Concordium account that will own the key (base58). */
  account: string;
  /** The key registry the binding is made in. */
  keyRegistry: ContractAddress;
  /** The genesis hash of the chain, 64 lowercase hex characters. It stops a proof being replayed on another chain. */
  genesisHash: string;
  /** The uncompressed secp256k1 public key, 65 bytes with the 0x04 prefix. */
  publicKey: Uint8Array;
  /** The namespace the key is bound under: `eip155:<chainId>`, or the legacy bare `eip155` (the default). */
  namespace?: string;
}

const u32 = (n: number): Uint8Array => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, true);
  return out;
};
const u64 = (text: string): Uint8Array => {
  if (!UINT.test(text)) throw new Error('a contract index must be a decimal number');
  // DataView would wrap a number of 2^64 or more to a small one, which would sign for a different contract.
  if (BigInt(text) >= 1n << 64n) throw new Error('a contract index must fit in 64 bits');
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(text), true);
  return out;
};
const text = (value: string): Uint8Array => {
  const bytes = new TextEncoder().encode(value);
  return concat([u32(bytes.length), bytes]);
};
const bytestring = (value: Uint8Array): Uint8Array => concat([u32(value.length), value]);
const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const hexBytes = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

function checkRequest(request: BindingRequest): void {
  if (!HEX64.test(request.genesisHash))
    throw new Error('the genesis hash must be 64 lowercase hex characters');
  if (request.publicKey.length !== 65 || request.publicKey[0] !== 4)
    throw new Error('the public key must be 65 bytes in uncompressed form');
  if (!isBindingNamespace(request.namespace ?? BINDING_NAMESPACE))
    throw new Error('the namespace must be eip155 or eip155:<chainId>');
}

/**
 * The bytes the EVM key signs to prove it consents to be bound to the account:
 * "CIS-8/v1/canonical", the account (32 bytes), the key registry (index and subindex, 8 bytes each,
 * little-endian), the genesis hash, the namespace, the external key id (namespace, key type and key), and the
 * proof scheme. Strings and byte strings carry a 4-byte little-endian length.
 */
export function canonicalBindingMessage(request: BindingRequest): Uint8Array {
  checkRequest(request);
  const namespace = request.namespace ?? BINDING_NAMESPACE;
  return concat([
    new TextEncoder().encode(CANONICAL_PREFIX),
    AccountAddress.fromBase58(request.account).decodedAddress,
    u64(request.keyRegistry.index),
    u64(request.keyRegistry.subindex),
    hexBytes(request.genesisHash),
    text(namespace),
    text(namespace),
    text(BINDING_REGISTER_KEY_TYPE),
    bytestring(request.publicKey),
    text(BINDING_PROOF_SCHEME),
  ]);
}

/**
 * The JSON parameter for CIS-8.registerExternalKey. `signature` is the 65-byte r,s,v signature the EVM key
 * produced with EIP-191 personal_sign over canonicalBindingMessage(request).
 */
export function registerExternalKeyParameter(request: BindingRequest, signature: Uint8Array): unknown {
  checkRequest(request);
  if (signature.length !== 65) throw new Error('the proof signature must be 65 bytes');
  return {
    external_key: {
      key_type: BINDING_REGISTER_KEY_TYPE,
      namespace: request.namespace ?? BINDING_NAMESPACE,
      public_key: [...request.publicKey],
    },
    metadata: [],
    proof: { scheme: BINDING_PROOF_SCHEME, signature: [...signature] },
  };
}

/** The JSON parameter for CIS-8004.register: an agent that carries a bound EVM key as its external reference. */
export function registerAgentParameter(input: {
  keyRegistry: ContractAddress;
  publicKey: Uint8Array;
  /** The namespace the key was bound under. Default: the legacy bare `eip155`. */
  namespace?: string;
}): unknown {
  if (input.publicKey.length !== 65 || input.publicKey[0] !== 4)
    throw new Error('the public key must be 65 bytes in uncompressed form');
  if (!isBindingNamespace(input.namespace ?? BINDING_NAMESPACE))
    throw new Error('the namespace must be eip155 or eip155:<chainId>');
  return {
    agent_uri: { None: [] },
    metadata_hash: { None: [] },
    initial_metadata: [],
    external_reference: {
      Some: [
        {
          contract_address: {
            index: Number(input.keyRegistry.index),
            subindex: Number(input.keyRegistry.subindex),
          },
          kind: {
            Cis8: [
              {
                key_type: BINDING_REGISTER_KEY_TYPE,
                namespace: input.namespace ?? BINDING_NAMESPACE,
                public_key: [...input.publicKey],
              },
            ],
          },
        },
      ],
    },
  };
}

const keyIdentifier = (publicKey: Uint8Array, namespace: string) => {
  if (publicKey.length !== 65 || publicKey[0] !== 4)
    throw new Error('the public key must be 65 bytes in uncompressed form');
  if (!isBindingNamespace(namespace)) throw new Error('the namespace must be eip155 or eip155:<chainId>');
  return { key_type: BINDING_REGISTER_KEY_TYPE, namespace, public_key: [...publicKey] };
};

/**
 * The JSON parameter for CIS-8004.setExternalReference: points an agent at the key bound under `namespace`. Only the
 * agent's owner can send it. The previous reference stops resolving to this agent once it is replaced.
 */
export function setExternalReferenceParameter(input: {
  tokenId: string;
  keyRegistry: ContractAddress;
  publicKey: Uint8Array;
  namespace: string;
}): unknown {
  if (!/^[0-9a-f]{16}$/.test(input.tokenId))
    throw new Error('the token id must be 16 lowercase hex characters');
  return {
    token_id: input.tokenId,
    external_reference: {
      Some: [
        {
          contract_address: {
            index: Number(input.keyRegistry.index),
            subindex: Number(input.keyRegistry.subindex),
          },
          kind: { Cis8: [keyIdentifier(input.publicKey, input.namespace)] },
        },
      ],
    },
  };
}

/**
 * The JSON parameter for CIS-8.revoke: revokes the binding of one key under one namespace. Other namespaces holding the
 * same key are separate records and are not touched.
 */
export function revokeExternalKeyParameter(input: { publicKey: Uint8Array; namespace: string }): unknown {
  return { identifier: keyIdentifier(input.publicKey, input.namespace) };
}

/** The JSON parameter for CIS-8004.revoke. The token id is 16 lowercase hex characters. */
export function revokeAgentParameter(input: { tokenId: string; reason?: string }): unknown {
  if (!/^[0-9a-f]{16}$/.test(input.tokenId))
    throw new Error('the token id must be 16 lowercase hex characters');
  return {
    reason: input.reason === undefined ? { None: [] } : { Some: [input.reason.slice(0, 200)] },
    token_id: input.tokenId,
  };
}
