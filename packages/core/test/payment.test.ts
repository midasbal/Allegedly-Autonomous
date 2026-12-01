import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '../src/bytes.js';
import { DEFAULT_POLICY } from '../src/policy.js';
import {
  ERC6492_MAGIC,
  compressPublicKey,
  evaluatePayment,
  normalizeSignature,
  recoverSigner,
} from '../src/payment.js';
import type { Policy, PrecheckDetail, X402Requirements } from '../src/types.js';
import {
  NOW,
  REQUIREMENTS,
  newAccount,
  signAuthorization,
  signedPayment,
  withRecoveryByte,
} from './support/payments.js';

const opts = { policy: DEFAULT_POLICY, nowUnix: NOW };

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('key recovery and normalization', () => {
  it('recovers the signer, outputs the compressed key and checks it hashes to from', async () => {
    const p = await signedPayment();
    const out = await evaluatePayment(p.paymentPayload, REQUIREMENTS, opts);
    expect(out.verdict).toBeNull();
    expect(out.recovered?.address.toLowerCase()).toBe(p.account.address.toLowerCase());
    const expected = bytesToHex(compressPublicKey(hexToBytes(p.account.publicKey)));
    expect(out.recovered?.publicKey).toBe(expected);
    expect(out.recovered?.publicKey).toMatch(/^0[23][0-9a-f]{64}$/);
    expect(out.payment.eip712?.chainId).toBe('84532');
  });

  it('rebuilds the same digest the reference signer used (checked by recovering a reference signature)', async () => {
    const p = await signedPayment();
    const out = await evaluatePayment(p.paymentPayload, REQUIREMENTS, opts);
    const direct = await recoverSigner(out.payment.eip712!.digest, p.signature);
    expect(direct.address.toLowerCase()).toBe(p.account.address.toLowerCase());
  });

  it.each([
    ['27 or 28 as produced by wallets', (s: string) => s],
    ['0 or 1 as raw recovery ids', (s: string) => withRecoveryByte(s, parseInt(s.slice(130), 16) - 27)],
  ])('recovers the same key when the recovery byte is %s', async (_label, convert) => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    payload.payload.signature = convert(p.signature) as `0x${string}`;
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toBeNull();
    expect(out.recovered?.address.toLowerCase()).toBe(p.account.address.toLowerCase());
  });

  it('normalizeSignature maps 0 and 1 to 27 and 28 and rejects anything else', () => {
    const body = '11'.repeat(64);
    expect(normalizeSignature(`0x${body}00`).endsWith('1b')).toBe(true);
    expect(normalizeSignature(`0x${body}01`).endsWith('1c')).toBe(true);
    expect(normalizeSignature(`0x${body}1b`).endsWith('1b')).toBe(true);
    expect(normalizeSignature(`0x${body}1c`).endsWith('1c')).toBe(true);
    expect(() => normalizeSignature(`0x${body}1d`)).toThrow();
    expect(() => normalizeSignature(`0x${body}`)).toThrow();
  });
});

describe('tamper detection', () => {
  it.each([
    [
      'the nonce',
      (p: Awaited<ReturnType<typeof signedPayment>>) =>
        (p.paymentPayload.payload.authorization.nonce = `0x${'cd'.repeat(32)}`),
    ],
    [
      'the validity window',
      (p: Awaited<ReturnType<typeof signedPayment>>) =>
        (p.paymentPayload.payload.authorization.validBefore = String(NOW + 61)),
    ],
    [
      'the payer address',
      (p: Awaited<ReturnType<typeof signedPayment>>) =>
        (p.paymentPayload.payload.authorization.from = newAccount().address),
    ],
  ])('refuses a payment whose %s was changed after signing', async (_label, mutate) => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    mutate({ ...p, paymentPayload: payload });
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'signature_mismatch' });
  });

  it('refuses an unrecoverable signature', async () => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    payload.payload.signature = `0x${'00'.repeat(65)}`;
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'signature_mismatch' });
  });

  it('takes the EIP-712 domain from the seller, never from the payer', async () => {
    const account = newAccount();
    const authorization = (await signedPayment(account)).authorization;
    // sign with a different token name: the seller's domain says USDC, so recovery must not yield the payer
    const forged = await account.signTypedData({
      domain: {
        name: 'Evil',
        version: '2',
        chainId: 84532,
        verifyingContract: REQUIREMENTS.asset as `0x${string}`,
      },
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
        from: authorization.from as `0x${string}`,
        to: authorization.to as `0x${string}`,
        value: BigInt(authorization.value),
        validAfter: BigInt(authorization.validAfter),
        validBefore: BigInt(authorization.validBefore),
        nonce: authorization.nonce as `0x${string}`,
      },
    });
    const payload = {
      x402Version: 2,
      accepted: REQUIREMENTS,
      payload: { authorization, signature: forged, domain: { name: 'Evil', version: '2' } },
    };
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'signature_mismatch' });
  });
});

describe('pre-checks run before any signature work', () => {
  type Mutation = (input: { payload: any; requirements: X402Requirements; policy: Policy }) => void;
  const cases: [PrecheckDetail, string, Mutation][] = [
    [
      'scheme_unsupported',
      'a scheme other than exact',
      ({ requirements }) => void (requirements.scheme = 'upto'),
    ],
    [
      'scheme_unsupported',
      'a network that is not an EVM chain',
      ({ requirements, policy }) => {
        requirements.network = 'solana:devnet';
        policy.allowedNetworks = ['solana:devnet'];
      },
    ],
    [
      'scheme_unsupported',
      'an unknown asset transfer method',
      ({ requirements }) =>
        void (requirements.extra = { ...requirements.extra, assetTransferMethod: 'magic' }),
    ],
    [
      'network_not_allowed',
      'a network outside the policy',
      ({ policy }) => void (policy.allowedNetworks = ['eip155:8453']),
    ],
    [
      'network_mismatch',
      'an accepted network that differs from the requirements',
      ({ payload }) => void (payload.accepted.network = 'eip155:8453'),
    ],
    [
      'asset_mismatch',
      'an accepted asset that differs from the requirements',
      ({ payload }) => void (payload.accepted.asset = `0x${'11'.repeat(20)}`),
    ],
    [
      'pay_to_mismatch',
      'an accepted payTo that differs from the requirements',
      ({ payload }) => void (payload.accepted.payTo = `0x${'22'.repeat(20)}`),
    ],
    [
      'pay_to_mismatch',
      'an authorization paying someone else',
      ({ payload }) => void (payload.payload.authorization.to = `0x${'22'.repeat(20)}`),
    ],
    [
      'amount_mismatch',
      'an accepted amount that differs',
      ({ payload }) => void (payload.accepted.amount = '1'),
    ],
    [
      'amount_mismatch',
      'an authorization with a different value',
      ({ payload }) => void (payload.payload.authorization.value = '9999'),
    ],
    [
      'address_shape',
      'a malformed asset address',
      ({ requirements }) => void (requirements.asset = '0x1234'),
    ],
    [
      'address_shape',
      'a malformed payer address',
      ({ payload }) => void (payload.payload.authorization.from = 'not-an-address'),
    ],
    [
      'nonce_shape',
      'a nonce that is not 32 bytes',
      ({ payload }) => void (payload.payload.authorization.nonce = '0x1234'),
    ],
    [
      'not_yet_valid',
      'a validity window that has not opened',
      ({ payload }) => void (payload.payload.authorization.validAfter = String(NOW + 10)),
    ],
    [
      'expired',
      'a validity window that has closed',
      ({ payload }) => void (payload.payload.authorization.validBefore = String(NOW)),
    ],
    [
      'missing_eip712_domain',
      'requirements without a token name',
      ({ requirements }) => void (requirements.extra = { version: '2' }),
    ],
    [
      'malformed_payload',
      'an amount that is not a decimal string',
      ({ requirements }) => void (requirements.amount = '1.5'),
    ],
    [
      'malformed_payload',
      'a payload without an authorization',
      ({ payload }) => void delete payload.payload.authorization,
    ],
    [
      'malformed_payload',
      'a payload without a signature',
      ({ payload }) => void delete payload.payload.signature,
    ],
    [
      'malformed_payload',
      'a payload that is not an object',
      ({ payload }) => void (payload.payload = 'nope'),
    ],
    [
      'malformed_payload',
      'a signature that is not hex',
      ({ payload }) => void (payload.payload.signature = '0xzz'),
    ],
  ];

  it.each(cases)('%s: %s', async (detail, _label, mutate) => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    const requirements = clone(REQUIREMENTS);
    const policy = clone(DEFAULT_POLICY);
    mutate({ payload, requirements, policy });
    const out = await evaluatePayment(payload, requirements, { policy, nowUnix: NOW });
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'precheck_failed', detail });
    expect(out.recovered).toBeNull();
  });

  it('records what was received even when the payment is refused', async () => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    payload.payload.authorization.validBefore = String(NOW);
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.payment.authorization?.validBefore).toBe(String(NOW));
    expect(out.payment.signature).toBe(p.signature);
    expect(out.payment.payloadKind).toBe('eip3009');
    expect(out.payment.accepted?.network).toBe('eip155:84532');
  });
});

describe('unsupported signature detection', () => {
  it('permit2 named by the requirements', async () => {
    const p = await signedPayment();
    const requirements = clone(REQUIREMENTS);
    requirements.extra = { ...requirements.extra, assetTransferMethod: 'permit2' };
    const out = await evaluatePayment(p.paymentPayload, requirements, opts);
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'unsupported_signature', detail: 'permit2' });
  });

  it('permit2 carried by the payload, which has no EIP-3009 authorization', async () => {
    const payload = {
      x402Version: 2,
      accepted: REQUIREMENTS,
      payload: {
        signature: `0x${'11'.repeat(65)}`,
        permit2Authorization: {
          from: `0x${'11'.repeat(20)}`,
          deadline: '1',
          nonce: '1',
          permitted: { token: REQUIREMENTS.asset, amount: '10000' },
        },
      },
    };
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'unsupported_signature', detail: 'permit2' });
    expect(out.payment.payloadKind).toBe('permit2');
    expect(out.payment.authorization).toBeNull();
  });

  it('an ERC-6492 wrapped signature, recognised by its magic suffix', async () => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    payload.payload.signature =
      `0x${'ab'.repeat(96)}${p.signature.slice(2)}${ERC6492_MAGIC}` as `0x${string}`;
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'unsupported_signature', detail: 'erc6492' });
  });

  it.each([64, 66, 130])('a signature of %i bytes is not ECDSA', async (length) => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    payload.payload.signature = `0x${'11'.repeat(length)}`;
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toEqual({
      decision: 'refuse',
      reason: 'unsupported_signature',
      detail: 'non_ecdsa_length',
    });
  });

  it('pre-checks take precedence: an expired payment with a 6492 signature is refused as expired', async () => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    payload.payload.authorization.validBefore = String(NOW);
    payload.payload.signature = `0x${'ab'.repeat(96)}${ERC6492_MAGIC}` as `0x${string}`;
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'precheck_failed', detail: 'expired' });
  });

  it('a permit2 payload on a network outside the policy is refused by the network pre-check first', async () => {
    const payload = {
      x402Version: 2,
      accepted: REQUIREMENTS,
      payload: { permit2Authorization: {}, signature: '0x00' },
    };
    const out = await evaluatePayment(payload, REQUIREMENTS, {
      policy: { ...DEFAULT_POLICY, allowedNetworks: ['eip155:8453'] },
      nowUnix: NOW,
    });
    expect(out.verdict).toEqual({
      decision: 'refuse',
      reason: 'precheck_failed',
      detail: 'network_not_allowed',
    });
  });

  it('a valid EOA payment is not flagged', async () => {
    const p = await signedPayment();
    const out = await evaluatePayment(p.paymentPayload, REQUIREMENTS, opts);
    expect(out.verdict).toBeNull();
  });
});

describe('the digest is bound to the payer, the token and the chain', () => {
  it('a signature for another chain id does not validate', async () => {
    const account = newAccount();
    const authorization = (await signedPayment(account)).authorization;
    const other = await signAuthorization(account, authorization);
    const requirements = clone(REQUIREMENTS);
    requirements.network = 'eip155:8453';
    const policy = { ...DEFAULT_POLICY, allowedNetworks: ['eip155:84532', 'eip155:8453'] };
    const payload = { x402Version: 2, accepted: requirements, payload: { authorization, signature: other } };
    const out = await evaluatePayment(payload, requirements, { policy, nowUnix: NOW });
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'signature_mismatch' });
  });
});
