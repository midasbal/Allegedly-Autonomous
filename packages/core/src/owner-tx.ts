import { AccountAddress, Transaction, verifyMessageSignature, type AccountSigner } from '@concordium/web-sdk';
import { hexToBytes } from './bytes.js';
import type { AccountKeysRecord } from './chain/reader.js';
import type { RegistryAddresses } from './types.js';

// Sponsored OWNER transactions. The native payment rail has the facilitator's sponsor account pay the fee of a payer's transfer.
// Onboarding an owner is the same idea for the owner's own contract calls: a new owner account holds no CCD, and the sponsor
// pays the fee of the few calls that make its agent accountable (bind a key, register an agent, set its wallet, anchor a
// mandate or an attestation). A transaction the sponsor co-signs is a promise to pay for whatever it does, so this file decides,
// from the signed transaction alone and before any chain read, whether it is exactly one of those calls on exactly the trusted
// registries and nothing else. It reads the transaction as untrusted input, strictly, and sends nothing.
//
// How it is signed (SDK 12.1.0, read in the payee and owner-sponsor work): a version 1 account transaction names its sponsor in its header (the
// sponsor's address and signature count), so the sponsor is fixed BEFORE anyone signs. Sender and sponsor sign the SAME digest
// (SHA-256 of a fixed prefix, the serialized header with the sponsor, and the payload), each with its own keys, so the two
// signatures do not depend on each other's order; the sender signs first here only so the sponsor never signs what its sender
// has not signed. The sponsor then adds its signature (`Transaction.sponsor`), the transaction is finalized
// (`Transaction.finalize`) and submitted. The sender is charged nothing; the sponsor is charged the energy the transaction uses.

/**
 * The calls a sponsor co-signs, and for each the registry it must be on and the most execution energy it may be signed with.
 * Measured on testnet (the payee and owner-sponsor work): CIS-8.registerExternalKey used 1,815 energy (2,239 in all, 20.4 CCD), CIS-8004.register
 * 3,286 (3,627 in all, 33.0 CCD), CIS-8004.setAgentWallet 2,047, CIS-8004.setMetadata of a mandate 1,935. The caps are three
 * times what was measured, rounded up: room for ordinary variation (a longer value costs more) and nowhere near the 30,000
 * the operator tool signs by default or the millions a hostile sender could write.
 */
export const OWNER_CALLS = {
  'CIS-8.registerExternalKey': { registry: 'keyRegistry', maxEnergy: 6000 },
  'CIS-8004.register': { registry: 'agentRegistry', maxEnergy: 10000 },
  'CIS-8004.setAgentWallet': { registry: 'agentRegistry', maxEnergy: 7000 },
  'CIS-8004.setMetadata': { registry: 'agentRegistry', maxEnergy: 8000 },
} as const satisfies Record<string, { registry: keyof RegistryAddresses; maxEnergy: number }>;
export type OwnerCall = keyof typeof OWNER_CALLS;

export interface OwnerCallSpec {
  registry: keyof RegistryAddresses;
  maxEnergy: number;
}

/**
 * The calls the PUBLIC service sponsors: the four above, and the owner revoking an agent. The revoke entrypoint has the same
 * trust as the others (a registry call from the owner, no CCD attached); what it adds is that the sponsor must check, against a
 * finalized block, that the agent named in the call is owned by the requester (the public service does that: see
 * apps/demo/src/public/sponsor.ts). Measured by a read-only dry run on testnet (2026-12-09, the owner of the demo agent revoking
 * it, nothing sent): 2,247 energy. The cap is three times that, rounded up, like the others.
 */
export const PUBLIC_OWNER_CALLS = {
  ...OWNER_CALLS,
  'CIS-8004.revoke': { registry: 'agentRegistry', maxEnergy: 7000 },
} as const satisfies Record<string, OwnerCallSpec>;
export const REVOKE_ENTRYPOINT = 'CIS-8004.revoke';

/** The metadata keys a sponsored setMetadata may write: the owner mandate and the owner attestation anchor. Nothing else. */
export const OWNER_METADATA_KEYS = ['aa/mandate', 'aa/attestation'] as const;

/** The longest a sponsored transaction may be valid for, in seconds, from now. */
export const MAX_OWNER_EXPIRY_SECONDS = 600;
/** The most sender signatures a sponsored transaction may carry (an owner account with several keys). */
export const MAX_OWNER_SIGNATURES = 4;

const OWNER_RATE_MARGIN_PERCENT = 125n;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(v).every((k) => allowed.includes(k)) && allowed.every((k) => k in v);
const DIGITS = /^(0|[1-9][0-9]{0,19})$/;
const uintText = (v: unknown): string | null => {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? String(v) : null;
  return typeof v === 'string' && DIGITS.test(v) ? v : null;
};
const account = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.length > 60) return null;
  try {
    return AccountAddress.fromBase58(v).address === v ? v : null;
  } catch {
    return null;
  }
};

export interface OwnerTransactionRecord {
  sender: string;
  nonce: string;
  expiry: string;
  /** The execution energy the sender signed for. */
  energy: string;
  numSignatures: string;
  sponsor: string;
  sponsorNumSignatures: string;
  amount: string;
  contract: { index: string; subindex: string };
  receiveName: string;
  /** The parameter, lowercase hex. */
  parameterHex: string;
  senderSignatures: { credential: string; key: string; signature: string }[];
}

/**
 * Reads the signed transaction of a sponsored owner call. Strict: the version, the exact fields of the transaction, header and
 * payload, canonical addresses, whole numbers, a sponsor named and no sponsor signature yet, sender signatures of the right shape,
 * and a payload that is a contract update (and nothing else) with a parameter of bounded size. Anything else is null.
 */
export function parseOwnerTransaction(
  value: unknown,
  options: { unsigned?: boolean } = {},
): OwnerTransactionRecord | null {
  if (!isRecord(value) || !keysAre(value, ['version', 'signatures', 'header', 'payload'])) return null;
  if (value['version'] !== 1) return null;
  const { header, payload, signatures } = value;
  if (
    !isRecord(header) ||
    !keysAre(header, ['sender', 'nonce', 'expiry', 'executionEnergyAmount', 'numSignatures', 'sponsor'])
  )
    return null;
  if (!isRecord(payload) || !isRecord(signatures)) return null;
  const sender = account(header['sender']);
  const nonce = uintText(header['nonce']);
  const expiry = uintText(header['expiry']);
  const energy = uintText(header['executionEnergyAmount']);
  const numSignatures = uintText(header['numSignatures']);
  const sponsorRecord = header['sponsor'];
  if (sender === null || nonce === null || expiry === null || energy === null || numSignatures === null)
    return null;
  if (!isRecord(sponsorRecord) || !keysAre(sponsorRecord, ['account', 'numSignatures'])) return null;
  const sponsor = account(sponsorRecord['account']);
  const sponsorNumSignatures = uintText(sponsorRecord['numSignatures']);
  if (sponsor === null || sponsorNumSignatures === null) return null;

  if (!Object.keys(signatures).every((k) => k === 'sender' || k === 'sponsor')) return null;
  const sponsorSigned = signatures['sponsor'];
  if (sponsorSigned !== undefined && (!isRecord(sponsorSigned) || Object.keys(sponsorSigned).length !== 0))
    return null;
  const senderSignatures: OwnerTransactionRecord['senderSignatures'] = [];
  if (options.unsigned === true) {
    // sponsor first: nobody has signed yet (the sender map is absent or empty), and the header says how many signatures the
    // sender WILL add, which the sponsor's own signature then covers
    const bySender = signatures['sender'];
    if (bySender !== undefined && (!isRecord(bySender) || Object.keys(bySender).length !== 0)) return null;
    const declared = Number(numSignatures);
    if (declared < 1 || declared > MAX_OWNER_SIGNATURES) return null;
  } else {
    if (!('sender' in signatures)) return null;
    const bySender = signatures['sender'];
    if (!isRecord(bySender)) return null;
    for (const [credential, keys] of Object.entries(bySender)) {
      if (!/^[0-9]{1,3}$/.test(credential) || !isRecord(keys)) return null;
      for (const [key, signature] of Object.entries(keys)) {
        if (!/^[0-9]{1,3}$/.test(key) || typeof signature !== 'string' || !/^[0-9a-f]{128}$/.test(signature))
          return null;
        senderSignatures.push({ credential, key, signature });
      }
    }
    if (senderSignatures.length < 1 || senderSignatures.length > MAX_OWNER_SIGNATURES) return null;
    if (Number(numSignatures) !== senderSignatures.length) return null;
  }

  // the payload is a contract update with exactly these fields: no init, no transfer, no module
  if (
    payload['type'] !== 'update' ||
    !keysAre(payload, ['type', 'amount', 'address', 'receiveName', 'message'])
  )
    return null;
  const amount = uintText(payload['amount']);
  const address = payload['address'];
  if (amount === null || !isRecord(address) || !keysAre(address, ['index', 'subindex'])) return null;
  const index = uintText(address['index']);
  const subindex = uintText(address['subindex']);
  const receiveName = payload['receiveName'];
  const message = payload['message'];
  if (index === null || subindex === null) return null;
  if (typeof receiveName !== 'string' || !/^[A-Za-z0-9_.\-]{3,100}$/.test(receiveName)) return null;
  if (typeof message !== 'string' || !/^([0-9a-f]{2}){0,2048}$/.test(message)) return null;

  return {
    sender,
    nonce,
    expiry,
    energy,
    numSignatures,
    sponsor,
    sponsorNumSignatures,
    amount,
    contract: { index, subindex },
    receiveName,
    parameterHex: message,
    senderSignatures,
  };
}

/** The transaction as the SDK reads it back (JSON, with the sender's signatures and no sponsor signature). */
export function ownerSignableJson(tx: OwnerTransactionRecord): Record<string, unknown> {
  const sender: Record<string, Record<string, string>> = {};
  for (const s of tx.senderSignatures) (sender[s.credential] ??= {})[s.key] = s.signature;
  return {
    version: 1,
    signatures: { sender },
    header: {
      sender: tx.sender,
      nonce: Number(tx.nonce),
      expiry: Number(tx.expiry),
      executionEnergyAmount: Number(tx.energy),
      numSignatures: Number(tx.numSignatures),
      sponsor: { account: tx.sponsor, numSignatures: Number(tx.sponsorNumSignatures) },
    },
    payload: {
      type: 'update',
      amount: tx.amount,
      address: { index: tx.contract.index, subindex: tx.contract.subindex },
      receiveName: tx.receiveName,
      message: tx.parameterHex,
    },
  };
}

/**
 * Sponsor first: adds the SPONSOR's signature to an unsigned owner transaction and returns it in the form the browser wallet's
 * `sendSponsoredTransaction` takes (web-sdk 12.1.0 `Transaction.signableFromJSON`, which the wallet runs on it). That form is the
 * SDK's JSON of a version 1 transaction with the header numbers (nonce, expiry, executionEnergyAmount, numSignatures) as
 * integers: the SDK's own `toJSON` writes some of them as strings and `signableFromJSON` then refuses them, so they are
 * converted here. The sender's signature map is empty: the wallet adds it, and submits. Nothing is sent anywhere by this.
 */
export async function sponsorSignOwnerTransaction(
  tx: OwnerTransactionRecord,
  signer: AccountSigner,
): Promise<Record<string, unknown>> {
  const signable = Transaction.signableFromJSON(ownerSignableJson(tx) as never);
  if (signable.version !== 1) throw new Error('only version 1 transactions can be sponsored');
  const sponsored = await Transaction.sponsor(signable, signer);
  const json = JSON.parse(
    JSON.stringify(Transaction.toJSON(sponsored as never), (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    ),
  ) as { header: Record<string, unknown> };
  for (const field of ['nonce', 'expiry', 'executionEnergyAmount', 'numSignatures'])
    json.header[field] = Number(json.header[field]);
  return json;
}

/**
 * Whether the sender's signature verifies against the keys the node reports for the sender's account. The SDK checks the
 * signature over the transaction's digest and each credential's threshold; it is given the keys the READER returned, nothing the
 * transaction says. No keys, keys of another account, or any error is false.
 */
export async function verifyOwnerSenderSignature(
  tx: OwnerTransactionRecord,
  keys: AccountKeysRecord | null,
): Promise<boolean> {
  if (keys === null || keys.accountAddress !== tx.sender) return false;
  try {
    const signable = Transaction.signableFromJSON(ownerSignableJson(tx) as never);
    if (signable.version !== 1) return false;
    return await Transaction.verifySignature(signable, signable.signatures.sender, accountInfoOfKeys(keys));
  } catch {
    return false;
  }
}

/** The shape the SDK's signature checks take for an account, built from the keys a node reported (never from the request). */
function accountInfoOfKeys(keys: AccountKeysRecord): never {
  const accountCredentials: Record<number, unknown> = {};
  for (const [index, credential] of Object.entries(keys.credentials))
    accountCredentials[Number(index)] = {
      v: 0,
      value: {
        type: 'normal',
        contents: {
          credentialPublicKeys: {
            threshold: credential.threshold,
            keys: Object.fromEntries(Object.entries(credential.keys).map(([i, k]) => [Number(i), k])),
          },
        },
      },
    };
  return {
    accountAddress: AccountAddress.fromBase58(keys.accountAddress),
    accountThreshold: keys.threshold,
    accountCredentials,
  } as never;
}

/**
 * Whether `signature` (what the wallet's signMessage returns: credential index, key index, 128 hex characters) is a valid
 * signature of `message` by the account that `keys` describe. The SDK hashes the message with the account address and a fixed
 * prefix, so a signature of a message is never a signature of a transaction. Any error, or keys of another account, is false.
 */
export async function verifyAccountMessage(
  account: string,
  message: string,
  signature: unknown,
  keys: AccountKeysRecord | null,
): Promise<boolean> {
  if (keys === null || keys.accountAddress !== account) return false;
  if (!isRecord(signature)) return false;
  for (const [credential, byKey] of Object.entries(signature)) {
    if (!/^[0-9]{1,3}$/.test(credential) || !isRecord(byKey)) return false;
    for (const [key, hex] of Object.entries(byKey))
      if (!/^[0-9]{1,3}$/.test(key) || typeof hex !== 'string' || !/^[0-9a-f]{128}$/.test(hex)) return false;
  }
  try {
    return await verifyMessageSignature(message, signature as never, accountInfoOfKeys(keys));
  } catch {
    return false;
  }
}

export type OwnerRefusal =
  | 'malformed_transaction'
  | 'sponsor_not_fee_payer'
  | 'sponsor_signatures_not_one'
  | 'sender_is_sponsor'
  | 'amount_not_zero'
  | 'contract_not_trusted'
  | 'entrypoint_not_allowed'
  | 'metadata_key_not_allowed'
  | 'parameter_malformed'
  | 'energy_too_high'
  | 'expired'
  | 'expiry_too_far';

/**
 * The parameter of CIS-8004.setMetadata: the token id (one length byte and that many bytes), the key (a 4-byte little-endian
 * length and that many bytes of UTF-8) and the value (a 4-byte length and its bytes). The metadata key, or null when the bytes
 * are not exactly that. Nothing is read past the end, and nothing may remain after the value.
 */
export function metadataKeyOf(parameterHex: string): string | null {
  try {
    const bytes = hexToBytes(parameterHex);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0;
    const tokenLength = bytes[at];
    if (tokenLength === undefined || tokenLength < 1 || tokenLength > 16) return null;
    at += 1 + tokenLength;
    if (at + 4 > bytes.length) return null;
    const keyLength = view.getUint32(at, true);
    at += 4;
    if (keyLength < 1 || keyLength > 64 || at + keyLength > bytes.length) return null;
    const key = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(at, at + keyLength));
    at += keyLength;
    if (at + 4 > bytes.length) return null;
    const valueLength = view.getUint32(at, true);
    at += 4;
    if (at + valueLength !== bytes.length) return null;
    return key;
  } catch {
    return null;
  }
}

/**
 * Whether the sponsor may co-sign this transaction, judged from the transaction alone: null if it may, or the reason it may not.
 * It must name this sponsor (with one signature), be sent by another account, move no CCD, call one of the four allowed
 * entrypoints on the registry that entrypoint belongs to (the trusted instances, compared exactly), write only the mandate or
 * attestation key when it sets metadata, be signed with no more energy than that call may need, and expire soon but not already.
 */
export function checkOwnerTransaction(
  tx: OwnerTransactionRecord,
  context: {
    sponsor: string;
    registry: RegistryAddresses;
    nowUnix: number;
    /** The calls that may be sponsored. Default: OWNER_CALLS. */
    calls?: Record<string, OwnerCallSpec>;
  },
): OwnerRefusal | null {
  if (tx.sponsor !== context.sponsor) return 'sponsor_not_fee_payer';
  if (tx.sponsorNumSignatures !== '1') return 'sponsor_signatures_not_one';
  if (tx.sender === context.sponsor) return 'sender_is_sponsor';
  if (tx.amount !== '0') return 'amount_not_zero';
  const calls: Record<string, OwnerCallSpec> = context.calls ?? OWNER_CALLS;
  const call = Object.hasOwn(calls, tx.receiveName) ? calls[tx.receiveName] : undefined;
  if (call === undefined) return 'entrypoint_not_allowed';
  const registry = context.registry[call.registry];
  // the instance has to be the trusted registry that entrypoint belongs to: the right name on the wrong contract is refused
  if (tx.contract.index !== registry.index || tx.contract.subindex !== registry.subindex) {
    const isTrusted = [context.registry.keyRegistry, context.registry.agentRegistry].some(
      (r) => r.index === tx.contract.index && r.subindex === tx.contract.subindex,
    );
    return isTrusted ? 'entrypoint_not_allowed' : 'contract_not_trusted';
  }
  if (tx.receiveName === 'CIS-8004.setMetadata') {
    const key = metadataKeyOf(tx.parameterHex);
    if (key === null) return 'parameter_malformed';
    if (!(OWNER_METADATA_KEYS as readonly string[]).includes(key)) return 'metadata_key_not_allowed';
  }
  if (BigInt(tx.energy) > BigInt(call.maxEnergy)) return 'energy_too_high';
  const expiry = Number(tx.expiry);
  if (expiry <= context.nowUnix) return 'expired';
  if (expiry > context.nowUnix + MAX_OWNER_EXPIRY_SECONDS) return 'expiry_too_far';
  return null;
}

/**
 * The most this transaction can cost the sponsor, in energy: the SDK's own cost of the transaction as signed (the signed
 * execution energy plus the cost of its size and its signatures, sender and sponsor), which is the limit the node charges
 * against. Null when the SDK cannot price it.
 */
export function ownerEnergyBound(tx: OwnerTransactionRecord): bigint | null {
  try {
    const signable = Transaction.signableFromJSON(ownerSignableJson(tx) as never);
    return BigInt(Transaction.getEnergyCost(signable as never).value);
  } catch {
    return null;
  }
}

/**
 * The most ANY sponsored owner call can cost the sponsor, in microCCD, at this price of energy: the largest execution energy a
 * call may be signed with, plus an allowance of 3,000 for the cost of its size and signatures (the largest parameter taken is
 * 2,048 bytes; measured base costs are 350 to 425), plus the quarter margin. It sizes the service's default budget, and is
 * at least what `ownerWorstCaseFeeMicroCcd` gives for any transaction the policy lets through.
 */
export function ownerLargestWorstCaseFeeMicroCcd(
  rate: { numerator: string; denominator: string },
  calls: Record<string, OwnerCallSpec> = OWNER_CALLS,
): bigint {
  const largest = Math.max(...Object.values(calls).map((c) => c.maxEnergy));
  const numerator = BigInt(largest + 3000) * BigInt(rate.numerator) * OWNER_RATE_MARGIN_PERCENT;
  const denominator = BigInt(rate.denominator) * 100n;
  return (numerator + denominator - 1n) / denominator;
}

/**
 * The most one sponsored owner call can cost the sponsor, in microCCD: its energy bound at the price of energy on chain
 * (`rate.numerator / rate.denominator` microCCD per energy) plus a quarter, rounded up. The sponsor reserves this before it signs.
 */
export function ownerWorstCaseFeeMicroCcd(
  tx: OwnerTransactionRecord,
  rate: { numerator: string; denominator: string },
): bigint | null {
  const energy = ownerEnergyBound(tx);
  if (energy === null) return null;
  const numerator = energy * BigInt(rate.numerator) * OWNER_RATE_MARGIN_PERCENT;
  const denominator = BigInt(rate.denominator) * 100n;
  return (numerator + denominator - 1n) / denominator;
}
