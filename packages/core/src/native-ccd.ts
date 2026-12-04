import { AccountAddress, Cbor, CborAccountAddress, TokenAmount, Transaction } from '@concordium/web-sdk';
import { ACCOUNTABILITY_EXTENSION_KEY } from './extension-key.js';
import type { AccountKeysRecord, TokenInfoRecord } from './chain/reader.js';
import { CCD_ACCOUNT_NAMESPACE } from './namespaces.js';
import type { PrecheckDetail, Verdict, X402Requirements } from './types.js';
import type { TokenInvalidDetail, VerdictV2 } from './types-v2.js';

// The native Concordium rail of x402 (@x402/concordium, scheme "exact", network ccd:<genesis prefix>): the payer signs a V1
// SPONSORED transaction (a CCD transfer, or a protocol-level token transfer) naming the facilitator's account as sponsor, and
// the facilitator adds its signature, submits it and pays the fee. This file reads such a payment as untrusted input, strictly,
// before any chain read and long before the facilitator is asked: nothing here sends anything.
//
// The payer is identified by its ACCOUNT SIGNATURE, not by a recovered key: the sender's signature is checked against the
// keys the node reports for that account at the pinned block (verifyCcdSenderSignature). Which agent the payment is for is
// claimed in extensions["allegedly-autonomous"].agentToken, and the claim is only believed if the agent's registered wallet
// is the sender.

export const CCD_PAYLOAD_KIND = 'ccd-exact-sponsored-v1' as const;
/** The namespace a native payment's match, selection and binding carry: the account itself, no key bound anywhere. */
export { CCD_ACCOUNT_NAMESPACE };
const CCD_NETWORK = /^ccd:[0-9a-f]{32}$/;
const TOKEN_ID = /^[0-9a-f]{16}$/;
/** The longest a sponsored payment may be valid for, in seconds: the facilitator scheme's own cap. */
export const MAX_CCD_EXPIRY_SECONDS = 600;

/**
 * The most execution energy a native payment may be signed with, by kind of transfer. The sponsor pays for what a transaction
 * uses, and for the whole of the signed amount if it runs out, so the signed amount bounds what a payer can make the sponsor
 * spend. Measured (testnet, SDK 12.1.0): the SDK signs 300 for a CCD transfer and 400 for a token transfer, and one settled
 * CCD transfer was charged 635 energy in all (the 300, and 335 of base cost for its size and two signatures). The caps are twice
 * what the SDK signs: room for the SDK to change its defaults, nowhere near the 1,000,000 a hostile payer could write.
 */
export const MAX_EXECUTION_ENERGY = { ccd: 600, plt: 800 } as const;
/**
 * The base cost of a transaction in energy that is not execution energy (its size and signatures). Measured 335 for a
 * transfer with one sender and one sponsor signature; the worst-case estimate takes twice that, for accounts with more keys.
 */
export const BASE_COST_ENERGY = 700;
/** The worst-case estimate allows the price of energy to rise by a quarter between the estimate and the settlement. */
const RATE_MARGIN_PERCENT = 125n;

/**
 * The most one native settlement can cost the sponsor, in microCCD, by the kind of transfer and the price of energy
 * (`rate.numerator / rate.denominator` microCCD per energy): the largest signed execution energy the gate accepts plus the
 * base cost, at the rate plus a margin, rounded up. The facilitator reserves this before it submits anything.
 */
export function worstCaseFeeMicroCcd(
  kind: 'ccd' | 'plt',
  rate: { numerator: string; denominator: string },
): bigint {
  const energy = BigInt(MAX_EXECUTION_ENERGY[kind] + BASE_COST_ENERGY);
  const numerator = energy * BigInt(rate.numerator) * RATE_MARGIN_PERCENT;
  const denominator = BigInt(rate.denominator) * 100n;
  return (numerator + denominator - 1n) / denominator;
}

/**
 * What a transfer of a protocol-level token must agree with at the pinned block: the token exists there, and its decimals are
 * the ones the sender wrote the amount in. Null when it does. A CCD transfer has nothing to check.
 */
export function tokenInvalidOf(
  tx: CcdTransactionRecord,
  info: TokenInfoRecord | null,
): TokenInvalidDetail | null {
  if (tx.kind !== 'plt') return null;
  if (info === null) return 'unknown_token';
  return tx.decimals === String(info.decimals) ? null : 'decimals_mismatch';
}

export interface CcdSignature {
  credential: string;
  key: string;
  /** 64 bytes, lowercase hex. */
  signature: string;
}

/** A native payment's transaction, decoded. Every number is a decimal string, as every number in a receipt is. */
export interface CcdTransactionRecord {
  version: '1';
  sender: string;
  nonce: string;
  expiry: string;
  /** The execution energy the sender signed for. */
  energy: string;
  numSignatures: string;
  sponsor: string;
  sponsorNumSignatures: string;
  /** `ccd`: a CCD transfer. `plt`: a protocol-level token transfer. */
  kind: 'ccd' | 'plt';
  /** `CCD`, or the token id. */
  asset: string;
  toAddress: string;
  /** Atomic units. */
  amount: string;
  /** PLT only: the decimals the transfer was written with. */
  decimals: string | null;
  /** PLT only: the CBOR token operations the sender signed, as hex. */
  operationsHex: string | null;
  senderSignatures: CcdSignature[];
}

/** What a receipt records about a native payment. */
export interface ReceiptCcdPaymentV2 {
  requirements: {
    scheme: string;
    network: string;
    asset: string;
    amount: string;
    payTo: string;
    feePayer: string | null;
    /** The seller's timeout in seconds, which bounds how far out the expiry may be, or null when it set none. */
    maxTimeoutSeconds: string | null;
  };
  /** What the payment said it accepted (strings only, null where it said nothing), or null if it carried no `accepted`. */
  accepted: {
    network: string | null;
    asset: string | null;
    payTo: string | null;
    amount: string | null;
  } | null;
  payloadKind: typeof CCD_PAYLOAD_KIND;
  /** What the payload turned out to be: a native sponsored transaction, or malformed. */
  payloadForm: typeof CCD_PAYLOAD_KIND | 'malformed';
  /** The agent token the payment names, or null when it names none. */
  tokenClaim: string | null;
  transaction: CcdTransactionRecord | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(v).every((k) => allowed.includes(k)) && allowed.every((k) => k in v);
const DIGITS = /^(0|[1-9][0-9]{0,19})$/;

/** A non-negative integer given as a JSON number or a decimal string, as a decimal string. null for anything else. */
function uintText(v: unknown): string | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? String(v) : null;
  return typeof v === 'string' && DIGITS.test(v) ? v : null;
}

function account(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 60) return null;
  try {
    // only the canonical base58 form of an address is taken
    return AccountAddress.fromBase58(v).address === v ? v : null;
  } catch {
    return null;
  }
}

/**
 * Whether the text is a Concordium account address in its canonical form: Base58Check with the account version byte, 32 bytes of
 * address and the 4-byte checksum, decoded by the SDK. A string of the right alphabet and length whose checksum is wrong is not one.
 */
export const isConcordiumAccount = (text: unknown): boolean => account(text) !== null;

/** The one operation of a token update, which must be a plain transfer with no memo: its recipient, amount and decimals. */
function decodeTokenTransfer(
  operationsHex: string,
): { recipient: string; amount: string; decimals: number } | null {
  try {
    const operations = Cbor.decode(Cbor.fromJSON(operationsHex), 'TokenOperation[]') as unknown;
    if (!Array.isArray(operations) || operations.length !== 1) return null;
    const op = operations[0] as Record<string, unknown>;
    if (!isRecord(op) || Object.keys(op).length !== 1 || !('transfer' in op)) return null;
    const transfer = op['transfer'];
    if (!isRecord(transfer)) return null;
    // no memo, and nothing else the sender might have tucked into the operation
    for (const [k, v] of Object.entries(transfer)) {
      if (k === 'amount' || k === 'recipient') continue;
      if (k === 'memo' && v === undefined) continue;
      return null;
    }
    const recipient = transfer['recipient'];
    const amount = transfer['amount'];
    if (!CborAccountAddress.instanceOf(recipient) || !TokenAmount.instanceOf(amount)) return null;
    const to = recipient.address.toString();
    return { recipient: to, amount: amount.value.toString(), decimals: amount.decimals };
  } catch {
    return null;
  }
}

/**
 * Reads the signed transaction of a native payment. Strict: the version, the exact set of fields of the transaction, its header
 * and its payload, every address in its canonical form, every number a whole number, a sponsor named and no sponsor signature
 * yet, at least one sender signature of the right shape, and a payload that is exactly one CCD transfer or exactly one
 * protocol-level token transfer without a memo. Anything else is null: the payment is malformed.
 */
export function parseSignedTransaction(value: unknown): CcdTransactionRecord | null {
  if (!isRecord(value) || !keysAre(value, ['version', 'signatures', 'header', 'payload'])) return null;
  if (value['version'] !== 1) return null;
  const { header, payload, signatures } = value as Record<string, unknown>;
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

  // the signatures: the sender's, and nothing from the sponsor yet (it signs after the gate and the facilitator have verified)
  // (the SDK writes an empty "sponsor" entry before the sponsor has signed; a filled one is refused)
  if (!Object.keys(signatures).every((k) => k === 'sender' || k === 'sponsor') || !('sender' in signatures))
    return null;
  const sponsorSigned = signatures['sponsor'];
  if (sponsorSigned !== undefined && (!isRecord(sponsorSigned) || Object.keys(sponsorSigned).length !== 0))
    return null;
  const sender_ = signatures['sender'];
  if (!isRecord(sender_)) return null;
  const senderSignatures: CcdSignature[] = [];
  for (const [credential, keys] of Object.entries(sender_)) {
    if (!/^[0-9]{1,3}$/.test(credential) || !isRecord(keys)) return null;
    for (const [key, signature] of Object.entries(keys)) {
      if (!/^[0-9]{1,3}$/.test(key) || typeof signature !== 'string' || !/^[0-9a-f]{128}$/.test(signature))
        return null;
      senderSignatures.push({ credential, key, signature });
    }
  }
  if (senderSignatures.length < 1 || senderSignatures.length > 16) return null;
  if (Number(numSignatures) !== senderSignatures.length) return null;

  const base = {
    version: '1' as const,
    sender,
    nonce,
    expiry,
    energy,
    numSignatures,
    sponsor,
    sponsorNumSignatures,
    senderSignatures,
  };
  const type = payload['type'];
  if (type === 'transfer') {
    // a plain CCD transfer: not "transferWithMemo", and no field beyond these three
    if (!keysAre(payload, ['type', 'toAddress', 'amount'])) return null;
    const toAddress = account(payload['toAddress']);
    const amount = uintText(payload['amount']);
    if (toAddress === null || amount === null) return null;
    return { ...base, kind: 'ccd', asset: 'CCD', toAddress, amount, decimals: null, operationsHex: null };
  }
  if (type === 'tokenUpdate') {
    if (!keysAre(payload, ['type', 'tokenId', 'operations'])) return null;
    const tokenId = payload['tokenId'];
    const operations = payload['operations'];
    if (typeof tokenId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(tokenId)) return null;
    if (typeof operations !== 'string' || !/^([0-9a-f]{2}){1,1024}$/.test(operations)) return null;
    const transfer = decodeTokenTransfer(operations);
    if (transfer === null || account(transfer.recipient) === null) return null;
    return {
      ...base,
      kind: 'plt',
      asset: tokenId,
      toAddress: transfer.recipient,
      amount: transfer.amount,
      decimals: String(transfer.decimals),
      operationsHex: operations,
    };
  }
  return null;
}

/** The transaction as the SDK reads it back (JSON, with the sender's signatures and no sponsor signature). */
export function ccdSignableJson(tx: CcdTransactionRecord): Record<string, unknown> {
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
    payload:
      tx.kind === 'ccd'
        ? { type: 'transfer', toAddress: tx.toAddress, amount: tx.amount }
        : { type: 'tokenUpdate', tokenId: tx.asset, operations: tx.operationsHex },
  };
}

/**
 * Whether the sender's signature on the transaction verifies against the keys the node reports for the sender's account. The
 * SDK does the check (the signature over the transaction's digest, each credential's threshold, the account's threshold); it
 * is given the keys the READER returned, which are the keys at the pinned block and nothing the payment says. No keys, a
 * record for another account, or any error is false.
 */
export async function verifyCcdSenderSignature(
  tx: CcdTransactionRecord,
  keys: AccountKeysRecord | null,
): Promise<boolean> {
  if (keys === null || keys.accountAddress !== tx.sender) return false;
  try {
    const signable = Transaction.signableFromJSON(ccdSignableJson(tx) as never);
    if (signable.version !== 1) return false;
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
    return await Transaction.verifySignature(signable, signable.signatures.sender, {
      accountAddress: AccountAddress.fromBase58(keys.accountAddress),
      accountThreshold: keys.threshold,
      accountCredentials,
    } as never);
  } catch {
    return false;
  }
}

export interface CcdEvaluation {
  payment: ReceiptCcdPaymentV2;
  /** A refusal when a payment-level check failed, or null when the payment passed every check that needs no chain read. */
  verdict: Verdict | null;
}

const refuse = (payment: ReceiptCcdPaymentV2, detail: PrecheckDetail): CcdEvaluation => ({
  payment,
  verdict: { decision: 'refuse', reason: 'precheck_failed', detail },
});

/** The agent token a native payment names, at extensions["allegedly-autonomous"].agentToken, or null. */
export function tokenClaimOf(paymentPayload: unknown): string | null {
  if (!isRecord(paymentPayload)) return null;
  const extensions = paymentPayload['extensions'];
  if (!isRecord(extensions)) return null;
  const mine = extensions[ACCOUNTABILITY_EXTENSION_KEY];
  if (!isRecord(mine)) return null;
  const token = mine['agentToken'];
  return typeof token === 'string' && TOKEN_ID.test(token) ? token : null;
}

const boundedText = (v: unknown): string | null => (typeof v === 'string' && v.length <= 1024 ? v : null);

/**
 * The verdict a native payment gets before any chain read: the payment-level refusal, or token_claim_missing when the payment
 * names no agent. null when it can go on to the chain. A replay calls this too, with the recorded payment.
 */
export function ccdPaymentVerdict(evaluation: CcdEvaluation): VerdictV2 | null {
  if (evaluation.verdict !== null) return evaluation.verdict;
  if (evaluation.payment.tokenClaim === null) return { decision: 'refuse', reason: 'token_claim_missing' };
  return null;
}

/** What a payment moves, for the owner mandate: the network, the asset, the recipient and the atomic amount. */
export function ccdMandateTerms(payment: ReceiptCcdPaymentV2): {
  network: string;
  asset: string;
  payTo: string;
  value: string;
} | null {
  if (payment.transaction === null) return null;
  return {
    network: payment.requirements.network,
    asset: payment.requirements.asset,
    payTo: payment.requirements.payTo,
    value: payment.transaction.amount,
  };
}

/** Whether a payment is for the native Concordium rail: its requirements name a ccd: network. */
export const isCcdRequirements = (requirements: { network?: unknown }): boolean =>
  typeof requirements.network === 'string' && requirements.network.startsWith('ccd:');

/**
 * Judges a native payment against the seller's requirements, with no chain read: the requirements, the shape of the payload,
 * what it says it accepted, the sponsor (which must be the fee payer the seller's facilitator advertised in the requirements),
 * the recipient, the exact amount and asset, and the expiry. The sender's signature and the agent claim are checked after,
 * against the chain.
 */
export function evaluateCcdPayment(
  paymentPayload: unknown,
  requirements: X402Requirements,
  options: { allowedNetworks: readonly string[]; nowUnix: number },
): CcdEvaluation {
  const feePayerRaw = isRecord(requirements.extra) ? requirements.extra['feePayer'] : undefined;
  const feePayer = typeof feePayerRaw === 'string' ? feePayerRaw : null;
  const root = isRecord(paymentPayload) ? paymentPayload : null;
  const inner = root !== null && isRecord(root['payload']) ? root['payload'] : null;
  const accepted = root !== null && isRecord(root['accepted']) ? root['accepted'] : null;
  const transaction = inner === null ? null : parseSignedTransaction(inner['signedTransaction']);
  const payment: ReceiptCcdPaymentV2 = {
    requirements: {
      scheme: requirements.scheme,
      network: requirements.network,
      asset: requirements.asset,
      amount: requirements.amount,
      payTo: requirements.payTo,
      feePayer,
      maxTimeoutSeconds:
        requirements.maxTimeoutSeconds === undefined ? null : String(requirements.maxTimeoutSeconds),
    },
    accepted:
      accepted === null
        ? null
        : {
            network: boundedText(accepted['network']),
            asset: boundedText(accepted['asset']),
            payTo: boundedText(accepted['payTo']),
            amount: boundedText(accepted['amount']),
          },
    payloadKind: CCD_PAYLOAD_KIND,
    payloadForm: transaction === null ? 'malformed' : CCD_PAYLOAD_KIND,
    tokenClaim: tokenClaimOf(paymentPayload),
    transaction,
  };

  if (requirements.scheme !== 'exact') return refuse(payment, 'scheme_unsupported');
  if (!options.allowedNetworks.includes(requirements.network)) return refuse(payment, 'network_not_allowed');
  if (!CCD_NETWORK.test(requirements.network)) return refuse(payment, 'scheme_unsupported');
  if (!DIGITS.test(requirements.amount) || account(requirements.payTo) === null)
    return refuse(payment, 'malformed_payload');
  if (transaction === null) return refuse(payment, 'malformed_payload');

  // the payment must agree with what it says it accepted
  // (a field that is not a short string counts as unsaid, exactly as the record keeps it, so a replay reaches the same result)
  if (payment.accepted !== null) {
    const said = payment.accepted;
    const agrees = (value: string | null, expected: string): boolean => value === null || value === expected;
    if (!agrees(said.network, requirements.network)) return refuse(payment, 'network_mismatch');
    if (!agrees(said.asset, requirements.asset)) return refuse(payment, 'asset_mismatch');
    if (!agrees(said.payTo, requirements.payTo)) return refuse(payment, 'pay_to_mismatch');
    if (!agrees(said.amount, requirements.amount)) return refuse(payment, 'amount_mismatch');
  }

  // the sponsor: the account the seller's facilitator advertised as its fee payer, and never the sender itself
  if (transaction.sender === transaction.sponsor) return refuse(payment, 'sender_is_sponsor');
  if (feePayer === null || transaction.sponsor !== feePayer) return refuse(payment, 'sponsor_not_fee_payer');

  if (transaction.toAddress !== requirements.payTo) return refuse(payment, 'pay_to_mismatch');
  if (transaction.amount !== requirements.amount) return refuse(payment, 'amount_mismatch');
  if (transaction.asset !== requirements.asset) return refuse(payment, 'asset_mismatch');
  // the signed execution energy bounds what the sponsor can be made to pay for this payment (see MAX_EXECUTION_ENERGY)
  if (Number(transaction.energy) > MAX_EXECUTION_ENERGY[transaction.kind])
    return refuse(payment, 'energy_too_high');

  const expiry = Number(transaction.expiry);
  if (expiry <= options.nowUnix) return refuse(payment, 'expired');
  // the expiry may not be further out than the seller's own timeout (at most 600 s): a payment that stays valid for long is
  // a payment the sponsor could be made to submit long after the gate looked at it
  const limit = Math.min(
    MAX_CCD_EXPIRY_SECONDS,
    Math.max(0, requirements.maxTimeoutSeconds ?? MAX_CCD_EXPIRY_SECONDS),
  );
  if (expiry > options.nowUnix + limit) return refuse(payment, 'expiry_too_far');
  return { payment, verdict: null };
}
