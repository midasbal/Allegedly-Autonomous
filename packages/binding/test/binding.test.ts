import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import {
  canonicalBindingMessage,
  registerAgentParameter,
  registerExternalKeyParameter,
  revokeAgentParameter,
} from '../src/index.js';

// A fixed, publicly known test key (0x01 repeated). It is not a secret and holds nothing.
const TEST_KEY = `0x${'01'.repeat(32)}` as const;
const publicKey = Uint8Array.from(Buffer.from(privateKeyToAccount(TEST_KEY).publicKey.slice(2), 'hex'));

const request = {
  account: '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR',
  keyRegistry: { index: '12801', subindex: '0' },
  genesisHash: '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796',
  publicKey,
};

// GOLDEN: the message below was produced by an independent implementation (the M0 spike script) whose proofs the
// Concordium testnet CIS-8 registry accepted. This package must reproduce it byte for byte.
const GOLDEN =
  '4349532d382f76312f63616e6f6e6963616ca08ab629d73c2e58b44939fc21c7b2c52268e84ff5e2decc9a1567a1dba0f936013200000000000000000000000000004221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796060000006569703135350600000065697031353516000000736563703235366b312d756e636f6d7072657373656441000000041b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f70beaf8f588b541507fed6a642c5ab42dfdf8120a7f639de5122d47a69a8e8d116000000657468657265756d2d706572736f6e616c2d7369676e';

describe('canonicalBindingMessage', () => {
  it('reproduces the message the testnet registry accepted, byte for byte', () => {
    expect(Buffer.from(canonicalBindingMessage(request)).toString('hex')).toBe(GOLDEN);
  });

  it('changes when the chain, the registry, the account or the key changes', () => {
    const base = Buffer.from(canonicalBindingMessage(request)).toString('hex');
    const other = (patch: Partial<typeof request>) =>
      Buffer.from(canonicalBindingMessage({ ...request, ...patch })).toString('hex');
    expect(other({ genesisHash: 'aa'.repeat(32) })).not.toBe(base);
    expect(other({ keyRegistry: { index: '12802', subindex: '0' } })).not.toBe(base);
    expect(other({ account: '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G' })).not.toBe(base);
    const flipped = Uint8Array.from(publicKey);
    flipped[10] = (flipped[10] ?? 0) ^ 1;
    expect(other({ publicKey: flipped })).not.toBe(base);
  });

  it.each([
    ['a short genesis hash', { genesisHash: 'ab' }],
    ['an upper-case genesis hash', { genesisHash: 'AA'.repeat(32) }],
    ['a compressed key', { publicKey: publicKey.slice(0, 33) }],
    ['a key without the 0x04 prefix', { publicKey: Uint8Array.from(publicKey, (b, i) => (i === 0 ? 2 : b)) }],
    ['a non-numeric contract index', { keyRegistry: { index: '12801x', subindex: '0' } }],
    ['an invalid account address', { account: 'not-an-account' }],
  ])('rejects %s', (_label, patch) => {
    expect(() => canonicalBindingMessage({ ...request, ...patch })).toThrow();
  });
});

describe('contract parameters', () => {
  it('registerExternalKeyParameter carries the key, the proof scheme and the signature', () => {
    const signature = Uint8Array.from({ length: 65 }, (_, i) => i);
    const json = registerExternalKeyParameter(request, signature) as {
      external_key: { key_type: string; namespace: string; public_key: number[] };
      proof: { scheme: string; signature: number[] };
    };
    expect(json.external_key).toMatchObject({ key_type: 'secp256k1-uncompressed', namespace: 'eip155' });
    expect(json.external_key.public_key).toEqual([...publicKey]);
    expect(json.proof).toEqual({ scheme: 'ethereum-personal-sign', signature: [...signature] });
    expect(() => registerExternalKeyParameter(request, new Uint8Array(64))).toThrow('65 bytes');
  });

  it('registerAgentParameter points the agent at the bound key', () => {
    expect(registerAgentParameter({ keyRegistry: request.keyRegistry, publicKey })).toMatchObject({
      external_reference: {
        Some: [
          {
            contract_address: { index: 12801, subindex: 0 },
            kind: { Cis8: [{ key_type: 'secp256k1-uncompressed', namespace: 'eip155' }] },
          },
        ],
      },
    });
  });

  it('revokeAgentParameter validates the token id and bounds the reason', () => {
    expect(revokeAgentParameter({ tokenId: '4106000000000000', reason: 'x'.repeat(500) })).toMatchObject({
      token_id: '4106000000000000',
    });
    expect(() => revokeAgentParameter({ tokenId: 'xyz' })).toThrow();
    const long = revokeAgentParameter({ tokenId: '4106000000000000', reason: 'x'.repeat(500) }) as {
      reason: { Some: string[] };
    };
    expect(long.reason.Some[0]?.length).toBe(200);
  });
});
