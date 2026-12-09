import { RECEIPT } from './facts';

/*
 * A machine-readable line for the receipt card, in the style of a passport's (two lines of 44 characters, only A to Z,
 * 0 to 9 and the filler "<"). The format is borrowed for looks; it is not an ICAO document. The fields are real
 * (the receipt id, the finalized block, the amount as signed, the payer address) and the check digits use the ICAO
 * 9303 rule (weights 7, 3, 1 repeating; digits as themselves, A to Z as 10 to 35, "<" as 0), so each can be verified.
 */

export const MRZ_LENGTH = 44;

const WEIGHTS = [7, 3, 1] as const;

export function mrzCharValue(ch: string): number {
  if (ch === '<') return 0;
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  if (ch >= 'A' && ch <= 'Z') return ch.charCodeAt(0) - 55;
  throw new Error(`not an MRZ character: ${ch}`);
}

export function mrzCheckDigit(field: string): number {
  let sum = 0;
  for (let i = 0; i < field.length; i += 1) {
    sum += mrzCharValue(field.charAt(i)) * (WEIGHTS[i % 3] ?? 1);
  }
  return sum % 10;
}

const pad = (text: string) => (text + '<'.repeat(MRZ_LENGTH)).slice(0, MRZ_LENGTH);
/** Only A to Z and 0 to 9 survive; anything else becomes the filler. */
const clean = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]/g, '<');

export interface MrzFields {
  /** The receipt id, hex. */
  id: string;
  /** The finalized block height, decimal digits, or null for a receipt that pinned none. */
  blockHeight: string | null;
  /** The amount as signed, in atomic units, decimal digits. */
  amountRaw: string;
  /** The payer's address; the first 8 hex characters after 0x are used. */
  payerAddress: string;
  /** "accountable", or the refusal reason. */
  verdict: string;
  /** "BASESEPOLIA" and the like. */
  rail: string;
}

/** The two lines, built from a receipt's own fields. */
export function mrzFor(fields: MrzFields): readonly [string, string] {
  const id = clean(fields.id.slice(0, 12));
  const block = (fields.blockHeight ?? '0').replace(/[^0-9]/g, '').slice(0, 8) || '0';
  const amount = fields.amountRaw
    .replace(/[^0-9]/g, '')
    .slice(-7)
    .padStart(7, '0');
  const payer = clean(fields.payerAddress.replace(/^0x/i, '').slice(0, 8));
  const line1 = pad(`R<${clean(fields.rail)}<<${clean(fields.verdict)}`);
  const line2 = pad([id, block, amount, payer].map((field) => `${field}${mrzCheckDigit(field)}`).join(''));
  return [line1, line2];
}

/** The landing page's receipt. */
export function receiptMrz(): readonly [string, string] {
  return mrzFor({
    id: RECEIPT.id,
    blockHeight: RECEIPT.blockHeight,
    amountRaw: RECEIPT.amountRaw,
    payerAddress: RECEIPT.payerAddress,
    verdict: RECEIPT.verdict,
    rail: 'BASESEPOLIA',
  });
}
