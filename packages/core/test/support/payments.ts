// Test support: build x402 EVM exact payments signed by a reference implementation (viem signTypedData),
// independent of the digest code in src/payment.ts.
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import type { Eip3009Authorization, Hex, X402Requirements } from '../../src/types.js';

export const NOW = 1_795_000_000;

export const REQUIREMENTS: X402Requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '10000',
  payTo: '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f',
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
};

export function newAccount(): PrivateKeyAccount {
  return privateKeyToAccount(generatePrivateKey());
}

export function baseAuthorization(from: string): Eip3009Authorization {
  return {
    from,
    to: REQUIREMENTS.payTo,
    value: REQUIREMENTS.amount,
    validAfter: '0',
    validBefore: String(NOW + 60),
    nonce: `0x${'ab'.repeat(32)}`,
  };
}

export async function signAuthorization(
  account: PrivateKeyAccount,
  authorization: Eip3009Authorization,
): Promise<Hex> {
  return account.signTypedData({
    domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: REQUIREMENTS.asset as Hex },
    types: {
      TransferWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'TransferWithAuthorization',
    message: {
      from: authorization.from as Hex,
      to: authorization.to as Hex,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as Hex,
    },
  });
}

export interface SignedPayment {
  account: PrivateKeyAccount;
  paymentPayload: {
    x402Version: number;
    accepted: X402Requirements;
    payload: { authorization: Eip3009Authorization; signature: Hex };
  };
  authorization: Eip3009Authorization;
  signature: Hex;
}

/** A validly signed payment from a fresh key. */
export async function signedPayment(account: PrivateKeyAccount = newAccount()): Promise<SignedPayment> {
  const authorization = baseAuthorization(account.address);
  const signature = await signAuthorization(account, authorization);
  return {
    account,
    authorization,
    signature,
    paymentPayload: { x402Version: 2, accepted: REQUIREMENTS, payload: { authorization, signature } },
  };
}

/** Replaces the recovery byte of a 65-byte signature. */
export function withRecoveryByte(signature: string, byte: number): Hex {
  return `0x${signature.slice(2, 130)}${byte.toString(16).padStart(2, '0')}`;
}
