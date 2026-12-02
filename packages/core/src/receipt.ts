import { hashMessage, recoverMessageAddress, recoverPublicKey } from 'viem';
import { bytesToHex, hexToBytes } from './bytes.js';
import { canonicalHash } from './canonical-json.js';
import { compressPublicKey } from './payment.js';
import type { Hex, Receipt, ReceiptBody, Settlement } from './types.js';
import type { AnyReceipt, ReceiptBodyV2, ReceiptV2 } from './types-v2.js';

export const RECEIPT_VERSION = '1' as const;
export const RECORDER_MESSAGE_PREFIX = 'allegedly-autonomous/receipt/v1:';
export const RECEIPT_VERSION_V2 = '2' as const;
/** The prefix of what a recorder signs on a v2 receipt. It differs from v1's so a signature cannot move between versions. */
export const RECORDER_MESSAGE_PREFIX_V2 = 'allegedly-autonomous/receipt/v2:';

/**
 * Signs receipt ids. A recorder is a dedicated key owned by whoever keeps the receipts. It is pluggable:
 * a local key, a hardware wallet or a remote signer all fit, as long as they can produce an EIP-191
 * personal_sign signature for a UTF-8 message.
 */
export interface Recorder {
  address: Hex;
  signMessage(message: string): Promise<Hex>;
}

/** Adapts a viem local account (or any object with the same two members) to a Recorder. */
export function recorderFromAccount(account: {
  address: Hex;
  signMessage(args: { message: string }): Promise<Hex>;
}): Recorder {
  return { address: account.address, signMessage: (message) => account.signMessage({ message }) };
}

/** The receipt id: lowercase hex SHA-256 of the RFC 8785 canonical form of the body. */
export function receiptId(body: ReceiptBody | ReceiptBodyV2): string {
  return canonicalHash(body);
}

/** The exact string a recorder signs: the domain prefix followed by the id. */
export function recorderMessage(id: string, version: '1' | '2' = '1'): string {
  return `${version === '2' ? RECORDER_MESSAGE_PREFIX_V2 : RECORDER_MESSAGE_PREFIX}${id}`;
}

export interface FinalizeOptions {
  recorder?: Recorder;
  settlement?: Settlement;
}

/**
 * Computes the id and, if a recorder is given, signs it. The recorder address must already be inside the
 * body, because the id commits to it: pass the same address to resolve() as `recorder`.
 */
export async function finalizeReceipt(body: ReceiptBody, options: FinalizeOptions = {}): Promise<Receipt> {
  const id = receiptId(body);
  const receipt: Receipt = { v: RECEIPT_VERSION, id, body };
  if (options.recorder) {
    if (body.recorder?.address.toLowerCase() !== options.recorder.address.toLowerCase()) {
      throw new Error('the receipt body must name the recorder address before it is hashed');
    }
    receipt.recorderSignature = await options.recorder.signMessage(recorderMessage(id));
  }
  if (options.settlement) receipt.settlement = options.settlement;
  return receipt;
}

/** The v2 counterpart of finalizeReceipt: v "2", and the recorder signs under the v2 prefix. */
export async function finalizeReceiptV2(
  body: ReceiptBodyV2,
  options: { recorder?: Recorder; settlement?: Settlement } = {},
): Promise<ReceiptV2> {
  const id = receiptId(body);
  const receipt: ReceiptV2 = { v: RECEIPT_VERSION_V2, id, body };
  if (options.recorder) {
    if (body.recorder?.address.toLowerCase() !== options.recorder.address.toLowerCase()) {
      throw new Error('the receipt body must name the recorder address before it is hashed');
    }
    receipt.recorderSignature = await options.recorder.signMessage(recorderMessage(id, '2'));
  }
  if (options.settlement) receipt.settlement = options.settlement;
  return receipt;
}

/** Attaches or replaces the settlement addendum. The addendum is outside the hashed body, so the id is unchanged. */
export function withSettlement<R extends AnyReceipt>(receipt: R, settlement: Settlement): R {
  return { ...receipt, settlement };
}

export interface SignatureCheck {
  ok: boolean;
  detail: string;
}

/** Verifies the recorder signature, if the receipt has one, against the recorder address inside the body. */
export async function verifyRecorderSignature(
  receipt: AnyReceipt,
): Promise<SignatureCheck & { present: boolean }> {
  const recorder = receipt.body.recorder;
  const signature = receipt.recorderSignature;
  if (signature === undefined && recorder === undefined)
    return { present: false, ok: true, detail: 'no recorder' };
  if (signature === undefined)
    return { present: true, ok: false, detail: 'the body names a recorder but there is no signature' };
  if (recorder === undefined)
    return { present: true, ok: false, detail: 'a signature is present but the body names no recorder' };
  try {
    const recovered = await recoverMessageAddress({
      message: recorderMessage(receipt.id, receipt.v),
      signature,
    });
    const ok = recovered.toLowerCase() === recorder.address.toLowerCase();
    return {
      present: true,
      ok,
      detail: ok ? `signed by ${recovered}` : `signature recovers to ${recovered}, not ${recorder.address}`,
    };
  } catch (error) {
    return {
      present: true,
      ok: false,
      detail: `signature could not be verified: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Recovers the recorder's compressed secp256k1 public key (33 bytes, lowercase hex) from the receipt's
 * signature, so the key can be looked up in the key registry. Returns null if there is no signature or it
 * does not recover.
 */
export async function recoverRecorderPublicKey(receipt: AnyReceipt): Promise<string | null> {
  if (receipt.recorderSignature === undefined) return null;
  try {
    const uncompressed = await recoverPublicKey({
      hash: hashMessage(recorderMessage(receipt.id, receipt.v)),
      signature: receipt.recorderSignature,
    });
    return bytesToHex(compressPublicKey(hexToBytes(uncompressed)));
  } catch {
    return null;
  }
}

function shapeProblem(value: unknown, version: '1' | '2'): string | null {
  if (typeof value !== 'object' || value === null) return 'not an object';
  const r = value as Record<string, unknown>;
  if (r['v'] !== version) return 'unsupported version';
  if (typeof r['id'] !== 'string' || !/^[0-9a-f]{64}$/.test(r['id']))
    return 'id must be 64 lowercase hex characters';
  const body = r['body'];
  if (typeof body !== 'object' || body === null) return 'missing body';
  if ((body as Record<string, unknown>)['type'] !== 'allegedly-autonomous/receipt') return 'wrong body type';
  return null;
}

/** Light structural check for a receipt v1 read from untrusted JSON. Full validation uses spec/receipt-v1.schema.json. */
export function assertReceiptShape(value: unknown): asserts value is Receipt {
  const why = shapeProblem(value, RECEIPT_VERSION);
  if (why !== null) throw new Error(`not a receipt v1: ${why}`);
}

/** The same light check for a receipt of either version. The error names the version the file claims. */
export function assertAnyReceiptShape(value: unknown): asserts value is AnyReceipt {
  const claimed = typeof value === 'object' && value !== null ? (value as { v?: unknown }).v : undefined;
  const version = claimed === RECEIPT_VERSION_V2 ? RECEIPT_VERSION_V2 : RECEIPT_VERSION;
  const why = shapeProblem(value, version);
  if (why !== null) throw new Error(`not a receipt v${version}: ${why}`);
}
