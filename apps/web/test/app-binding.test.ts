import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import {
  REVEAL_MESSAGE,
  agentKeyFromSignature,
  bindParameter,
  bindingRequestFor,
  registerParameter,
  revealAgentKey,
  signBindingProof,
  verifyBindingProof,
} from '../src/lib/app/binding';
import { receiptFields } from '../src/lib/app/receipt-fields';
import { mrzFor, receiptMrz } from '../src/lib/mrz';
import type { Eip1193 } from '../src/lib/app/metamask';

// A stand-in wallet: a key made for this test signs what MetaMask would sign (EIP-191 personal_sign). The page's own checking is real.
const account = privateKeyToAccount(generatePrivateKey());
const OWNER = '3XsqC5iqrX8fNJ4arWQBrxuQNmVQyUGoTRbisgiyKrobUB32A2';
const REGISTRY = { index: '15000', subindex: '0' };

const wallet = (signer = account): Eip1193 => ({
  request: async ({ method, params }) => {
    if (method !== 'personal_sign') throw new Error(`unexpected ${method}`);
    const hex = (params?.[0] as string).slice(2);
    const raw = new Uint8Array(hex.match(/../g)?.map((b) => Number.parseInt(b, 16)) ?? []);
    return signer.signMessage({ message: { raw } });
  },
});

describe('the agent key and its binding proof', () => {
  it('recovers the public key from a signature, and it is the account’s', async () => {
    const key = await revealAgentKey(wallet(), account.address);
    expect(key.address).toBe(account.address);
    expect(key.uncompressedHex).toBe(account.publicKey.slice(2).toLowerCase());
    expect(key.uncompressedHex).toHaveLength(130);
    expect(key.compressedHex).toHaveLength(66);
    expect(['02', '03']).toContain(key.compressedHex.slice(0, 2));
  });

  it('refuses a key that is not the account’s (a signature by another key)', async () => {
    const other = privateKeyToAccount(generatePrivateKey());
    const signature = await other.signMessage({ message: REVEAL_MESSAGE });
    await expect(agentKeyFromSignature(account.address, signature)).rejects.toMatchObject({
      reason: 'signature_invalid',
    });
  });

  it('signs the binding proof and verifies it in the page; the proof does not hold for another account or registry', async () => {
    const key = await revealAgentKey(wallet(), account.address);
    const request = bindingRequestFor({ account: OWNER, key, keyRegistry: REGISTRY });
    expect(request.namespace).toBe('eip155:84532');
    const proof = await signBindingProof(wallet(), key, request);
    expect(await verifyBindingProof(request, account.address, proof.signatureHex as `0x${string}`)).toBe(
      true,
    );
    const otherOwner = bindingRequestFor({
      account: '4owGDVCwzvcvSCZEtyMkRCCXh2MAGUDxfPzFg9RfHVBGaHDGw3',
      key,
      keyRegistry: REGISTRY,
    });
    expect(await verifyBindingProof(otherOwner, account.address, proof.signatureHex as `0x${string}`)).toBe(
      false,
    );
    const otherRegistry = bindingRequestFor({
      account: OWNER,
      key,
      keyRegistry: { index: '15001', subindex: '0' },
    });
    expect(
      await verifyBindingProof(otherRegistry, account.address, proof.signatureHex as `0x${string}`),
    ).toBe(false);
    const otherGenesis = bindingRequestFor({
      account: OWNER,
      key,
      keyRegistry: REGISTRY,
      genesisHash: 'ab'.repeat(32),
    });
    expect(await verifyBindingProof(otherGenesis, account.address, proof.signatureHex as `0x${string}`)).toBe(
      false,
    );
  });

  it('stops before anything is sent when the wallet signs with a different key', async () => {
    const key = await revealAgentKey(wallet(), account.address);
    const request = bindingRequestFor({ account: OWNER, key, keyRegistry: REGISTRY });
    const impostor = privateKeyToAccount(generatePrivateKey());
    await expect(signBindingProof(wallet(impostor), key, request)).rejects.toMatchObject({
      reason: 'signature_invalid',
    });
  });

  it('builds the two contract parameters from the proof', async () => {
    const key = await revealAgentKey(wallet(), account.address);
    const request = bindingRequestFor({ account: OWNER, key, keyRegistry: REGISTRY });
    const proof = await signBindingProof(wallet(), key, request);
    // the parameter carries the proof's signature (the contract checks it) and the key, as the module schema writes them
    const parameter = bindParameter(request, proof.signature) as {
      external_key: { namespace: string; public_key: number[] };
      proof: { signature: number[] };
    };
    expect(parameter.external_key.namespace).toBe('eip155:84532');
    expect(parameter.external_key.public_key).toHaveLength(65);
    expect(parameter.external_key.public_key[0]).toBe(4);
    expect(Buffer.from(parameter.proof.signature).toString('hex')).toBe(
      proof.signatureHex.slice(2).toLowerCase(),
    );
    expect(registerParameter(request)).toBeTruthy();
  });
});

describe('the receipt card’s data', () => {
  it('gives null, not a guess, for a receipt without the fields', () => {
    expect(receiptFields({})).toBeNull();
    expect(receiptFields({ id: 'a'.repeat(64), body: {} })).toBeNull();
    expect(receiptFields(null)).toBeNull();
  });

  it('builds the machine-readable lines from a receipt’s own fields, 44 characters each', () => {
    const [one, two] = mrzFor({
      id: 'ab12cd34ef56',
      blockHeight: '1234',
      amountRaw: '1000',
      payerAddress: '0xAbCd1234ef',
      verdict: 'ACCEPT',
      rail: 'BASESEPOLIA',
    });
    expect(one).toHaveLength(44);
    expect(two).toHaveLength(44);
    expect(one.startsWith('R<BASESEPOLIA<<ACCEPT')).toBe(true);
    expect(receiptMrz()[0]).toHaveLength(44);
  });
});
