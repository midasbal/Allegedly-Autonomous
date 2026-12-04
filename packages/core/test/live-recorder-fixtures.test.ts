import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { receiptId, verifyRecorderSignature } from '../src/receipt.js';
import { replay } from '../src/replay.js';
import type { ReceiptV2 } from '../src/types-v2.js';
import { FIXTURES_DIR } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';

// Two receipts of the live payee-check payments, one per rail, recorded with the reads of the recorder's own key. Their replay
// resolves the recorder from the recorded bytes: the same recorder key signed both, bound once, and found an Active agent on
// both. Before the receipt said where its recorder is bound, the native one warned key_not_bound.
const load = (name: string) =>
  JSON.parse(readFileSync(resolve(FIXTURES_DIR, `live-native-rail/${name}.json`), 'utf8')) as {
    receipt: { body: ReceiptV2['body']; recorderSignature: `0x${string}` };
    calls: RecordedCall[];
  };

describe.each([
  ['native', 'native-accept-ccd-payee-required-recorder-accountable'],
  ['EVM', 'evm-accept-payee-required-recorder-accountable'],
])('the %s payee receipt, recorded live', (_rail, name) => {
  it('replays recorder.accountable PASS from the recorded bytes, and every other check passes', async () => {
    const fixture = load(name);
    const receipt = {
      v: '2',
      id: receiptId(fixture.receipt.body),
      body: fixture.receipt.body,
      recorderSignature: fixture.receipt.recorderSignature,
    } as unknown as ReceiptV2;
    expect((await verifyRecorderSignature(receipt)).ok).toBe(true);
    const report = await replay(receipt, {
      reader: new RecordedChainReader(fixture.calls),
      recorderAccountability: true,
    });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    const recorder = report.checks.find((c) => c.name === 'recorder.accountable')!;
    expect(recorder.result).toBe('pass');
    expect(recorder.detail).toContain('5d06000000000000');
    expect(report.ok).toBe(true);
  });
});
