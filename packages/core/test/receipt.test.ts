import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { canonicalHash } from '../src/canonical-json.js';
import {
  RECORDER_MESSAGE_PREFIX,
  assertReceiptShape,
  finalizeReceipt,
  receiptId,
  recorderFromAccount,
  recorderMessage,
  verifyRecorderSignature,
  withSettlement,
} from '../src/receipt.js';
import type { Receipt } from '../src/types.js';
import { loadRecordedCase } from './support/fixtures.js';
import { receiptFor, recorderAccount } from './support/receipts.js';
import { schemaErrors } from './support/schema.js';

const accountable = loadRecordedCase('accountable');

describe('receipt id and recorder signature', () => {
  it('the id is the SHA-256 of the RFC 8785 canonical body', async () => {
    const receipt = await receiptFor(accountable);
    expect(receipt.id).toBe(canonicalHash(receipt.body));
    expect(receipt.id).toBe(receiptId(receipt.body));
  });

  it('the id does not depend on property order or on the settlement addendum', async () => {
    const receipt = await receiptFor(accountable);
    const reverseKeys = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(reverseKeys);
      if (typeof value === 'object' && value !== null) {
        return Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([k, v]) => [k, reverseKeys(v)]),
        );
      }
      return value;
    };
    const reordered = reverseKeys(receipt.body) as Receipt['body'];
    expect(Object.keys(reordered)).not.toEqual(Object.keys(receipt.body));
    expect(receiptId(reordered)).toBe(receipt.id);
    const settled = withSettlement(receipt, {
      network: 'eip155:84532',
      transactionHash: `0x${'12'.repeat(32)}`,
    });
    expect(settled.id).toBe(receipt.id);
    expect(schemaErrors(settled)).toEqual([]);
  });

  it('signs the domain-prefixed id with EIP-191 and the signature verifies', async () => {
    const receipt = await receiptFor(accountable);
    expect(recorderMessage(receipt.id)).toBe(`${RECORDER_MESSAGE_PREFIX}${receipt.id}`);
    expect(receipt.body.recorder?.address).toBe(recorderAccount.address);
    expect(await verifyRecorderSignature(receipt)).toMatchObject({ present: true, ok: true });
    expect(schemaErrors(receipt)).toEqual([]);
  });

  it('the signature covers the id: a signature for another receipt does not verify', async () => {
    const receipt = await receiptFor(accountable);
    const other = await receiptFor(loadRecordedCase('key-revoked'));
    const swapped: Receipt = { ...receipt, recorderSignature: other.recorderSignature! };
    expect((await verifyRecorderSignature(swapped)).ok).toBe(false);
  });

  it('a signature from a different key does not verify against the recorder in the body', async () => {
    const receipt = await receiptFor(accountable);
    const stranger = privateKeyToAccount(generatePrivateKey());
    const forged: Receipt = {
      ...receipt,
      recorderSignature: await stranger.signMessage({ message: recorderMessage(receipt.id) }),
    };
    expect(await verifyRecorderSignature(forged)).toMatchObject({ present: true, ok: false });
  });

  it('a recorder that signs without the domain prefix does not verify', async () => {
    const receipt = await receiptFor(accountable);
    const bare: Receipt = {
      ...receipt,
      recorderSignature: await recorderAccount.signMessage({ message: receipt.id }),
    };
    expect((await verifyRecorderSignature(bare)).ok).toBe(false);
  });

  it('refuses to sign a body that does not name the recorder, because the id must commit to it', async () => {
    const unsigned = await receiptFor(accountable, { sign: false });
    await expect(
      finalizeReceipt(unsigned.body, { recorder: recorderFromAccount(recorderAccount) }),
    ).rejects.toThrow('recorder');
  });

  it('reports a receipt that names a recorder but carries no signature', async () => {
    const receipt = await receiptFor(accountable);
    const { recorderSignature: _dropped, ...rest } = receipt;
    expect(await verifyRecorderSignature(rest as Receipt)).toMatchObject({ present: true, ok: false });
  });

  it('an unsigned receipt with no recorder has nothing to verify', async () => {
    const receipt = await receiptFor(accountable, { sign: false });
    expect(await verifyRecorderSignature(receipt)).toMatchObject({ present: false, ok: true });
  });
});

describe('assertReceiptShape', () => {
  it('accepts a real receipt', async () => {
    assertReceiptShape(await receiptFor(accountable));
  });
  it.each([
    [null],
    [{}],
    [{ v: '2', id: 'a'.repeat(64), body: { type: 'allegedly-autonomous/receipt' } }],
    [{ v: '1', id: 'short', body: { type: 'allegedly-autonomous/receipt' } }],
    [{ v: '1', id: 'a'.repeat(64), body: { type: 'something-else' } }],
  ])('rejects %j', (value) => {
    expect(() => assertReceiptShape(value)).toThrow('not a receipt v1');
  });
});
