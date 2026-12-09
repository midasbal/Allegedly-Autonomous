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

/** the two lines, built from the receipt's own fields */
export function receiptMrz(): readonly [string, string] {
  const id = RECEIPT.id.slice(0, 12).toUpperCase();
  const block = RECEIPT.blockHeight;
  const amount = RECEIPT.amountRaw.padStart(7, '0');
  const payer = RECEIPT.payerAddress.slice(2, 10).toUpperCase();
  const line1 = pad('R<BASESEPOLIA<<ACCOUNTABLE');
  const line2 = pad([id, block, amount, payer].map((field) => `${field}${mrzCheckDigit(field)}`).join(''));
  return [line1, line2];
}
