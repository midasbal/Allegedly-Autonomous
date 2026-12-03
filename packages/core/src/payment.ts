import { hashTypedData, recoverPublicKey } from 'viem';
import { publicKeyToAddress } from 'viem/utils';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from './bytes.js';
import type {
  Eip3009Authorization,
  Hex,
  PayloadKind,
  Policy,
  PrecheckDetail,
  ReceiptPayment,
  Verdict,
  X402Requirements,
} from './types.js';

/** ERC-6492 wraps a signature for a not-yet-deployed smart wallet and ends with this 32-byte magic value. */
export const ERC6492_MAGIC = '6492649264926492649264926492649264926492649264926492649264926492';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** At most 78 digits, the length of 2^256 - 1, so a hostile string cannot make BigInt parsing expensive. */
const UINT = /^(0|[1-9][0-9]{0,77})$/;
const NONCE = /^0x[0-9a-fA-F]{64}$/;
const SIGNATURE_HEX = /^0x([0-9a-fA-F]{2})*$/;
/** At most 15 digits, so the chain id is always a safe integer. */
const EIP155 = /^eip155:([1-9][0-9]{0,14})$/;

const MAX_UINT256 = (1n << 256n) - 1n;
/** Every string read from an untrusted payload is bounded before it is stored or compared. */
const MAX_FIELD_CHARS = 1024;
/** Far above any real signature, including an ERC-6492 wrapper, and far below anything that costs real memory. */
const MAX_SIGNATURE_CHARS = 16_384;

const isUint256 = (value: string): boolean => UINT.test(value) && BigInt(value) <= MAX_UINT256;

const TRANSFER_WITH_AUTHORIZATION = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

export interface PaymentEvaluation {
  /** What was received, recorded faithfully even when the payment is refused. */
  payment: ReceiptPayment;
  recovered: { publicKey: string; address: string } | null;
  /** A refusal when a payment-level check failed, or null when the payment passed every check up to key recovery. */
  verdict: Verdict | null;
}

export interface EvaluateOptions {
  /** Only the allowed networks are read. A receipt's policy (whose attestation requirement is in its wire form) is accepted too. */
  policy: Omit<Policy, 'attestationRequirement'>;
  /** The counterparty clock, in unix seconds. */
  nowUnix: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length > MAX_FIELD_CHARS) {
    throw new Error(`requirements.${name} must be a string of at most ${MAX_FIELD_CHARS} characters`);
  }
  return value;
}

/**
 * Validates untrusted JSON as the seller's payment requirements and copies only the known fields.
 * Anything else, including a __proto__ key, is dropped. Throws a readable error for a malformed input.
 */
export function parseRequirements(input: unknown): X402Requirements {
  if (!isRecord(input)) throw new Error('requirements must be an object');
  const out: X402Requirements = {
    scheme: requireString(input['scheme'], 'scheme'),
    network: requireString(input['network'], 'network'),
    asset: requireString(input['asset'], 'asset'),
    amount: requireString(input['amount'], 'amount'),
    payTo: requireString(input['payTo'], 'payTo'),
  };
  const timeout = input['maxTimeoutSeconds'];
  if (timeout !== undefined) {
    if (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout < 0) {
      throw new Error('requirements.maxTimeoutSeconds must be a non-negative integer');
    }
    out.maxTimeoutSeconds = timeout;
  }
  const extra = input['extra'];
  if (extra !== undefined) {
    if (!isRecord(extra)) throw new Error('requirements.extra must be an object');
    const copy: NonNullable<X402Requirements['extra']> = {};
    // feePayer: the native Concordium rail's requirement names the facilitator account that sponsors the transaction
    for (const key of ['name', 'version', 'assetTransferMethod', 'feePayer'] as const) {
      const v = extra[key];
      if (v !== undefined) copy[key] = requireString(v, `extra.${key}`);
    }
    out.extra = copy;
  }
  return out;
}

function snapshotRequirements(requirements: X402Requirements): ReceiptPayment['requirements'] {
  const extra = isRecord(requirements.extra) ? requirements.extra : {};
  const name = typeof extra['name'] === 'string' ? extra['name'] : null;
  const version = typeof extra['version'] === 'string' ? extra['version'] : null;
  return {
    scheme: requireString(requirements.scheme, 'scheme'),
    network: requireString(requirements.network, 'network'),
    asset: requireString(requirements.asset, 'asset'),
    amount: requireString(requirements.amount, 'amount'),
    payTo: requireString(requirements.payTo, 'payTo'),
    assetTransferMethod:
      typeof extra['assetTransferMethod'] === 'string' ? extra['assetTransferMethod'] : 'eip3009',
    domain: name !== null && version !== null ? { name, version } : null,
  };
}

const AUTHORIZATION_FIELDS = ['from', 'to', 'value', 'validAfter', 'validBefore', 'nonce'] as const;

function readAuthorization(inner: Record<string, unknown>): Eip3009Authorization | null {
  const raw = inner['authorization'];
  if (!isRecord(raw)) return null;
  const out: Partial<Eip3009Authorization> = {};
  for (const field of AUTHORIZATION_FIELDS) {
    const v = raw[field];
    if (typeof v !== 'string' || v.length > MAX_FIELD_CHARS) return null;
    out[field] = v;
  }
  return out as Eip3009Authorization;
}

function refuse(payment: ReceiptPayment, detail: PrecheckDetail): PaymentEvaluation {
  return { payment, recovered: null, verdict: { decision: 'refuse', reason: 'precheck_failed', detail } };
}

/** Normalizes the recovery byte of a 65-byte signature to the 27 or 28 form. Accepts 0, 1, 27 and 28. */
export function normalizeSignature(signature: string): Hex {
  const bytes = hexToBytes(signature);
  if (bytes.length !== 65) throw new Error('signature must be 65 bytes');
  let v = bytes[64]!;
  if (v === 0 || v === 1) v += 27;
  if (v !== 27 && v !== 28) throw new Error('unsupported recovery byte');
  bytes[64] = v;
  return `0x${bytesToHex(bytes)}`;
}

/** Compresses an uncompressed secp256k1 public key (65 bytes, 0x04 prefix) to its 33-byte form. */
export function compressPublicKey(uncompressed: Uint8Array): Uint8Array {
  return secp256k1.Point.fromBytes(uncompressed).toBytes(true);
}

/**
 * Rebuilds the EIP-712 TransferWithAuthorization digest. The domain always comes from the seller's
 * requirements (token name, version, chain id and token address), never from the payer.
 */
export function transferAuthorizationDigest(
  authorization: Eip3009Authorization,
  domain: { name: string; version: string; chainId: number; verifyingContract: string },
): Hex {
  return hashTypedData({
    domain: {
      name: domain.name,
      version: domain.version,
      chainId: domain.chainId,
      verifyingContract: domain.verifyingContract.toLowerCase() as Hex,
    },
    types: TRANSFER_WITH_AUTHORIZATION,
    primaryType: 'TransferWithAuthorization',
    message: {
      from: authorization.from.toLowerCase() as Hex,
      to: authorization.to.toLowerCase() as Hex,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as Hex,
    },
  });
}

/** Recovers the signer public key from a digest and a 65-byte signature. Returns the compressed key and the address. */
export async function recoverSigner(
  digest: Hex,
  signature: string,
): Promise<{ publicKey: string; address: string }> {
  const uncompressed = await recoverPublicKey({ hash: digest, signature: normalizeSignature(signature) });
  const publicKey = bytesToHex(compressPublicKey(hexToBytes(uncompressed)));
  return { publicKey, address: publicKeyToAddress(uncompressed) };
}

/**
 * Evaluates the payment against the seller's requirements and the policy, before any chain read.
 *
 * Order: requirements-level checks, payload shape, Permit2 detection, authorization-level checks,
 * the unsupported-signature rule (ERC-6492 suffix, non-65-byte signature), then digest, key recovery
 * and the check that the recovered key hashes to authorization.from.
 */
export async function evaluatePayment(
  paymentPayload: unknown,
  requirements: X402Requirements,
  options: EvaluateOptions,
): Promise<PaymentEvaluation> {
  if (!Number.isSafeInteger(options.nowUnix) || options.nowUnix < 0) {
    throw new Error('nowUnix must be a non-negative integer number of seconds');
  }
  const snapshot = snapshotRequirements(requirements);
  const root = isRecord(paymentPayload) ? paymentPayload : null;
  const inner = root !== null && isRecord(root['payload']) ? root['payload'] : null;
  const accepted = root !== null && isRecord(root['accepted']) ? root['accepted'] : null;

  const boundedSignature = (record: Record<string, unknown>): string | null => {
    const v = record['signature'];
    return typeof v === 'string' && v.length <= MAX_SIGNATURE_CHARS ? v : null;
  };

  let kind: PayloadKind = 'malformed';
  let authorization: Eip3009Authorization | null = null;
  let signature: string | null = null;
  if (inner !== null) {
    if ('permit2Authorization' in inner) {
      kind = 'permit2';
      signature = boundedSignature(inner);
    } else {
      authorization = readAuthorization(inner);
      signature = boundedSignature(inner);
      if (authorization !== null && signature !== null) {
        kind = 'eip3009';
      } else {
        authorization = null;
        signature = null;
      }
    }
  }

  const optionalString = (record: Record<string, unknown>, key: string): string | null => {
    const v = record[key];
    return typeof v === 'string' && v.length <= MAX_FIELD_CHARS ? v : null;
  };
  const acceptedSnapshot =
    accepted === null
      ? null
      : {
          network: optionalString(accepted, 'network'),
          asset: optionalString(accepted, 'asset'),
          payTo: optionalString(accepted, 'payTo'),
          amount: optionalString(accepted, 'amount'),
        };

  const payment: ReceiptPayment = {
    requirements: snapshot,
    payloadKind: kind,
    accepted: acceptedSnapshot,
    authorization,
    signature,
    eip712: null,
  };

  // 1. requirements-level checks
  if (snapshot.scheme !== 'exact') return refuse(payment, 'scheme_unsupported');
  if (!options.policy.allowedNetworks.includes(snapshot.network))
    return refuse(payment, 'network_not_allowed');
  const chain = EIP155.exec(snapshot.network);
  if (chain === null) return refuse(payment, 'scheme_unsupported');
  if (snapshot.assetTransferMethod !== 'eip3009' && snapshot.assetTransferMethod !== 'permit2') {
    return refuse(payment, 'scheme_unsupported');
  }
  if (!ADDRESS.test(snapshot.asset) || !ADDRESS.test(snapshot.payTo)) return refuse(payment, 'address_shape');
  if (!isUint256(snapshot.amount)) return refuse(payment, 'malformed_payload');

  // 2. payload shape and Permit2 detection (a Permit2 payload has no EIP-3009 authorization to check)
  if (kind === 'malformed') return refuse(payment, 'malformed_payload');
  if (kind === 'permit2' || snapshot.assetTransferMethod === 'permit2') {
    return {
      payment,
      recovered: null,
      verdict: { decision: 'refuse', reason: 'unsupported_signature', detail: 'permit2' },
    };
  }
  if (authorization === null || signature === null) return refuse(payment, 'malformed_payload');

  // 3. the payment must agree with what it says it accepted
  if (acceptedSnapshot !== null) {
    if (acceptedSnapshot.network !== null && acceptedSnapshot.network !== snapshot.network) {
      return refuse(payment, 'network_mismatch');
    }
    if (
      acceptedSnapshot.asset !== null &&
      acceptedSnapshot.asset.toLowerCase() !== snapshot.asset.toLowerCase()
    ) {
      return refuse(payment, 'asset_mismatch');
    }
    if (
      acceptedSnapshot.payTo !== null &&
      acceptedSnapshot.payTo.toLowerCase() !== snapshot.payTo.toLowerCase()
    ) {
      return refuse(payment, 'pay_to_mismatch');
    }
    if (acceptedSnapshot.amount !== null && acceptedSnapshot.amount !== snapshot.amount) {
      return refuse(payment, 'amount_mismatch');
    }
  }

  // 4. authorization-level checks
  if (!ADDRESS.test(authorization.from) || !ADDRESS.test(authorization.to))
    return refuse(payment, 'address_shape');
  if (
    !isUint256(authorization.value) ||
    !isUint256(authorization.validAfter) ||
    !isUint256(authorization.validBefore)
  ) {
    return refuse(payment, 'malformed_payload');
  }
  if (!NONCE.test(authorization.nonce)) return refuse(payment, 'nonce_shape');
  if (authorization.to.toLowerCase() !== snapshot.payTo.toLowerCase())
    return refuse(payment, 'pay_to_mismatch');
  if (BigInt(authorization.value) !== BigInt(snapshot.amount)) return refuse(payment, 'amount_mismatch');
  const now = BigInt(options.nowUnix);
  if (now < BigInt(authorization.validAfter)) return refuse(payment, 'not_yet_valid');
  if (now >= BigInt(authorization.validBefore)) return refuse(payment, 'expired');
  if (snapshot.domain === null) return refuse(payment, 'missing_eip712_domain');

  // 5. the unsupported-signature rule, before any recovery is attempted
  if (!SIGNATURE_HEX.test(signature)) return refuse(payment, 'malformed_payload');
  if (signature.slice(2).toLowerCase().endsWith(ERC6492_MAGIC)) {
    return {
      payment,
      recovered: null,
      verdict: { decision: 'refuse', reason: 'unsupported_signature', detail: 'erc6492' },
    };
  }
  if ((signature.length - 2) / 2 !== 65) {
    return {
      payment,
      recovered: null,
      verdict: { decision: 'refuse', reason: 'unsupported_signature', detail: 'non_ecdsa_length' },
    };
  }

  // 6. digest, recovery, and the check that the recovered key hashes to authorization.from
  let digest: Hex;
  try {
    digest = transferAuthorizationDigest(authorization, {
      name: snapshot.domain.name,
      version: snapshot.domain.version,
      chainId: Number(chain[1]),
      verifyingContract: snapshot.asset,
    });
  } catch {
    return refuse(payment, 'malformed_payload');
  }
  payment.eip712 = { chainId: chain[1]!, digest };
  let recovered: { publicKey: string; address: string };
  try {
    recovered = await recoverSigner(digest, signature);
  } catch {
    return { payment, recovered: null, verdict: { decision: 'refuse', reason: 'signature_mismatch' } };
  }
  if (recovered.address.toLowerCase() !== authorization.from.toLowerCase()) {
    return { payment, recovered, verdict: { decision: 'refuse', reason: 'signature_mismatch' } };
  }
  return { payment, recovered, verdict: null };
}
