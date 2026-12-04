// Receipts made by the gate during the live checks of the owner mandate, key rotation and attestation, recorded by
// scripts/record-live-receipts-v2.ts. Each fixture holds the receipt and every chain response its replay needed, so the
// replay is repeated here without a network. These are RECORDED, not constructed.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalHash } from '../src/canonical-json.js';
import { validateReceiptV2 } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import type { ReceiptV2 } from '../src/types-v2.js';
import { FIXTURES_DIR } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';
import { schemaErrorsV2 } from './support/schema.js';

interface LiveFixture {
  name: string;
  note: string;
  receipt: ReceiptV2;
  calls: RecordedCall[];
  liveReplay: { ok: boolean };
}

const dir = resolve(FIXTURES_DIR, 'live-gate-receipts');
const fixtures: LiveFixture[] = existsSync(dir)
  ? readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as LiveFixture)
  : [];

describe('receipts recorded from the live checks', () => {
  it.skipIf(fixtures.length > 0)('has no fixtures yet: they are recorded after the live checks', () => {
    expect(fixtures).toEqual([]);
  });

  describe.each(fixtures)('$name', (f) => {
    it('is a valid receipt v2 by the validator and the schema, and its id is the hash of its body', () => {
      expect(validateReceiptV2(f.receipt)).toEqual([]);
      expect(schemaErrorsV2(f.receipt)).toEqual([]);
      expect(canonicalHash(f.receipt.body)).toBe(f.receipt.id);
    });

    it('replays offline, every check passing, from the recorded chain responses', async () => {
      const report = await replay(f.receipt, { reader: new RecordedChainReader(f.calls) });
      expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
      expect(report.ok).toBe(true);
      expect(f.liveReplay.ok).toBe(true);
    });
  });
});
