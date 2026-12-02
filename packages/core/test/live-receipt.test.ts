import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertReceiptShape, receiptId, verifyRecorderSignature } from '../src/receipt.js';
import { replay } from '../src/replay.js';
import type { Receipt } from '../src/types.js';
import { FIXTURES_DIR } from './support/fixtures.js';
import { RecordedChainReader } from './support/recorded-reader.js';
import { schemaErrors } from './support/schema.js';

// RECORDED live fixture: a real x402 payment built from the funded payer key (not settled), resolved against the
// live Concordium testnet by `allegedly resolve` with a throwaway recorder key, and replayed by `allegedly replay`.
const dir = resolve(FIXTURES_DIR, 'live');
const receipt = JSON.parse(readFileSync(resolve(dir, 'receipt.json'), 'utf8')) as unknown;
const replayCalls = JSON.parse(readFileSync(resolve(dir, 'replay-calls.json'), 'utf8')) as {
  calls: ConstructorParameters<typeof RecordedChainReader>[0];
};

describe('the live receipt fixture', () => {
  it('is a receipt v1 that is valid under the JSON Schema', () => {
    assertReceiptShape(receipt);
    expect(schemaErrors(receipt)).toEqual([]);
  });

  it('records an accountable verdict for the funded payer key, at one finalized block', () => {
    const r = receipt as Receipt;
    expect(r.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(r.body.recovered?.address.toLowerCase()).toBe('0x999cc0e436d368fa77126eb5c956996ff060edc0');
    expect(r.body.payment.requirements.network).toBe('eip155:84532');
    expect(r.body.chain?.block.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.body.decoded?.keyOwner).toBe(r.body.decoded?.agentOwner);
    expect(r.body.reads.map((read) => read.id)).toEqual(['ownerOfKey', 'agentByExternalReference']);
    expect(r.settlement).toBeUndefined();
  });

  it('has an id that is the canonical hash of its body, and a valid recorder signature', async () => {
    const r = receipt as Receipt;
    expect(receiptId(r.body)).toBe(r.id);
    expect(await verifyRecorderSignature(r)).toMatchObject({ present: true, ok: true });
  });

  it('replays offline from the recorded live node responses, with every check passing', async () => {
    const report = await replay(receipt as Receipt, { reader: new RecordedChainReader(replayCalls.calls) });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    expect(report.ok).toBe(true);
    // The throwaway recorder that signed this receipt was never registered, so the check warns and does not fail.
    expect(report.checks.find((c) => c.name === 'recorder.accountable')).toMatchObject({
      result: 'warn',
      detail: expect.stringContaining('key_not_bound'),
    });
  });

  it('matches the output the CLI printed when it replayed the receipt live', () => {
    const printed = readFileSync(resolve(dir, 'replay-output.txt'), 'utf8');
    expect(printed).toContain(`receipt ${(receipt as Receipt).id}`);
    expect(printed).toContain('result: PASS');
    expect(printed).not.toContain('FAIL');
  });
});
