import { hashMessage, recoverMessageAddress, recoverPublicKey } from 'viem';
import { publicKeyToAddress } from 'viem/utils';
import {
  canonicalBindingMessage,
  registerAgentParameter,
  registerExternalKeyParameter,
  type BindingRequest,
} from '@allegedly-autonomous/binding';
import { compressPublicKey, hexToBytes, bytesToHex } from '@allegedly-autonomous/core';
import { BINDING_NAMESPACE, TESTNET_GENESIS } from './config';
import { AppError } from './errors';
import { personalSign, type Eip1193 } from './metamask';

// The agent key is the MetaMask account. Its public key is not given by MetaMask: it is recovered from a signature, as the
// binding flow does elsewhere in the repository (the CLI signs the proof with the key and recovers the public key from a
// signature). Two signatures, then: a harmless one that reveals the public key, and the binding proof itself over the canonical
// message that names the owner's account, the key registry, the chain and the key. The proof is checked in the page, by
// recovering its signer, BEFORE anything is sent to the sponsor.

export const REVEAL_MESSAGE =
  'Allegedly Autonomous: reveal the public key of this account, so it can be bound to an owner. This signs nothing that moves funds.';

export interface AgentKey {
  address: `0x${string}`;
  /** 65 bytes, uncompressed, 0x04 prefix, as lowercase hex without 0x. */
  uncompressedHex: string;
  /** 33 bytes, compressed, lowercase hex: how the registries and receipts name the key. */
  compressedHex: string;
}

/** Recovers the public key of an account from a signature, and checks that it is the account's. Pure: tested without a wallet. */
export async function agentKeyFromSignature(address: string, signature: `0x${string}`): Promise<AgentKey> {
  const uncompressed = await recoverPublicKey({ hash: hashMessage(REVEAL_MESSAGE), signature });
  if (publicKeyToAddress(uncompressed).toLowerCase() !== address.toLowerCase())
    throw new AppError('signature_invalid', 'the key recovered is not this account’s');
  const bytes = hexToBytes(uncompressed.slice(2));
  return {
    address: address as `0x${string}`,
    uncompressedHex: uncompressed.slice(2).toLowerCase(),
    compressedHex: bytesToHex(compressPublicKey(bytes)),
  };
}

export async function revealAgentKey(provider: Eip1193, address: string): Promise<AgentKey> {
  const signature = await personalSign(provider, address, new TextEncoder().encode(REVEAL_MESSAGE));
  return agentKeyFromSignature(address, signature as `0x${string}`);
}

export function bindingRequestFor(input: {
  account: string;
  key: AgentKey;
  keyRegistry: { index: string; subindex: string };
  genesisHash?: string;
}): BindingRequest {
  return {
    account: input.account,
    keyRegistry: input.keyRegistry,
    genesisHash: input.genesisHash ?? TESTNET_GENESIS,
    publicKey: hexToBytes(input.key.uncompressedHex),
    namespace: BINDING_NAMESPACE,
  };
}

export interface SignedProof {
  signature: Uint8Array;
  signatureHex: string;
  /** What was signed, as the registry will check it. */
  canonicalHex: string;
}

/**
 * Has MetaMask sign the binding proof (EIP-191 personal_sign over the canonical bytes) and verifies it here: the signer recovered
 * from the signature has to be the agent key. If it is not, nothing goes further.
 */
export async function signBindingProof(
  provider: Eip1193,
  key: AgentKey,
  request: BindingRequest,
): Promise<SignedProof> {
  const canonical = canonicalBindingMessage(request);
  const signatureHex = await personalSign(provider, key.address, canonical);
  const verified = await verifyBindingProof(request, key.address, signatureHex as `0x${string}`);
  if (!verified) throw new AppError('signature_invalid', 'the proof was not signed by the agent key');
  return { signature: hexToBytes(signatureHex.slice(2)), signatureHex, canonicalHex: bytesToHex(canonical) };
}

/** Whether `signature` is the agent key's EIP-191 signature of the canonical binding message of `request`. */
export async function verifyBindingProof(
  request: BindingRequest,
  address: string,
  signature: `0x${string}`,
): Promise<boolean> {
  try {
    const signer = await recoverMessageAddress({
      message: { raw: canonicalBindingMessage(request) },
      signature,
    });
    return signer.toLowerCase() === address.toLowerCase();
  } catch {
    return false;
  }
}

/** The parameters of the two sponsored calls: bind the key, then register the agent that carries it. */
export function bindParameter(request: BindingRequest, signature: Uint8Array): unknown {
  return registerExternalKeyParameter(request, signature);
}

export function registerParameter(request: BindingRequest): unknown {
  return registerAgentParameter({
    keyRegistry: request.keyRegistry,
    publicKey: request.publicKey,
    namespace: BINDING_NAMESPACE,
  });
}
