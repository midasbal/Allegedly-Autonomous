import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  addressOfCompressedKey,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
} from '@allegedly-autonomous/core';
import { NETWORK, readOwnerSponsorConfig, readSellerConfig } from '../src/config.js';

// The seller's payee claim and the owner sponsor's settings, as the environment gives them.
const account = privateKeyToAccount(generatePrivateKey());
const key = bytesToHex(compressPublicKey(hexToBytes(account.publicKey)));
const base = { AA_SELLER_PAY_TO: account.address, AA_DATA_DIR: '/tmp/x' };
const TOKEN = '9a06000000000000';

describe('the seller payee claim', () => {
  it('is absent by default', () => {
    expect(readSellerConfig(base).payee).toBeUndefined();
  });

  it('is the seller agent and the payTo key, for the EVM rail alone when the native rail is off', () => {
    const config = readSellerConfig({ ...base, AA_SELLER_PAYEE_AGENT: TOKEN, AA_SELLER_PAYEE_KEY: key });
    expect(config.payee).toEqual({ evm: { namespace: NETWORK, publicKey: key, agentToken: TOKEN } });
  });

  it('adds the native claim when the seller takes the native rail', () => {
    const config = readSellerConfig({
      ...base,
      AA_SELLER_PAYEE_AGENT: TOKEN,
      AA_SELLER_PAYEE_KEY: key,
      AA_SELLER_CCD_PAY_TO: '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C',
      AA_SELLER_CCD_OFFERS: 'CCD:1000',
    });
    expect(config.payee).toEqual({
      evm: { namespace: NETWORK, publicKey: key, agentToken: TOKEN },
      native: { agentToken: TOKEN },
    });
  });

  it.each<[string, Record<string, string>]>([
    ['a key with no agent', { AA_SELLER_PAYEE_KEY: key }],
    ['an agent with no key', { AA_SELLER_PAYEE_AGENT: TOKEN }],
    ['an agent that is not 16 hex characters', { AA_SELLER_PAYEE_AGENT: '9a06', AA_SELLER_PAYEE_KEY: key }],
    [
      'a key that is not compressed',
      { AA_SELLER_PAYEE_AGENT: TOKEN, AA_SELLER_PAYEE_KEY: account.publicKey.slice(2) },
    ],
    [
      'a key that does not hash to AA_SELLER_PAY_TO',
      {
        AA_SELLER_PAYEE_AGENT: TOKEN,
        AA_SELLER_PAYEE_KEY: bytesToHex(
          compressPublicKey(hexToBytes(privateKeyToAccount(generatePrivateKey()).publicKey)),
        ),
      },
    ],
  ])('refuses %s', (_name, env) => {
    expect(() => readSellerConfig({ ...base, ...env })).toThrow();
  });

  it('the key it takes hashes to the address', () => {
    expect(addressOfCompressedKey(key)?.toLowerCase()).toBe(account.address.toLowerCase());
  });
});

describe('the owner sponsor settings', () => {
  it('are off by default and on only by saying so', () => {
    expect(readOwnerSponsorConfig({})).toBeUndefined();
    expect(readOwnerSponsorConfig({ AA_OWNER_SPONSOR: 'off' })).toBeUndefined();
    expect(() => readOwnerSponsorConfig({ AA_OWNER_SPONSOR: 'yes' })).toThrow();
  });

  it('have a loopback host, a per-account and a global limit by default, and take overrides', () => {
    expect(readOwnerSponsorConfig({ AA_OWNER_SPONSOR: 'on' })).toEqual({
      host: '127.0.0.1',
      port: 4024,
      perAccount: 3,
      global: 20,
      windowSeconds: 86_400,
    });
    expect(
      readOwnerSponsorConfig({
        AA_OWNER_SPONSOR: 'on',
        AA_OWNER_SPONSOR_PORT: '4100',
        AA_OWNER_SPONSOR_PER_ACCOUNT: '5',
        AA_OWNER_SPONSOR_MAX_FEE_MICROCCD: '500000000',
      }),
    ).toMatchObject({ port: 4100, perAccount: 5, maxTotalMicroCcd: 500_000_000n });
  });

  it.each(['0', '-1', 'x', '70000'])('refuses the port %s', (port) => {
    expect(() => readOwnerSponsorConfig({ AA_OWNER_SPONSOR: 'on', AA_OWNER_SPONSOR_PORT: port })).toThrow();
  });
});
