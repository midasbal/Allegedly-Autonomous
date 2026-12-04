// Turns live receipts (receipt v2, made by the gate during the live checks of the mandate, key rotation and attestation) into offline fixtures.
//
// For each entry of the index file, the receipt is replayed against the live Concordium testnet through a
// RecordingChainReader. Every chain response the replay needed is saved with the receipt, so the same replay can be repeated
// offline in the tests (test/live-gate-receipts.test.ts) and the receipt can be carried into the spec vectors
// (scripts/generate-spec-vectors-v2.ts). A receipt that does not replay is refused: nothing is saved for it.
//
// The index file is a JSON array of { name, file, note }, where file is a path to the receipt JSON (relative to the index).
//
// Usage: pnpm --filter @allegedly-autonomous/core exec tsx scripts/record-live-receipts-v2.ts <index.json>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GrpcWebChainReader, assertAnyReceiptShape, replay } from '../src/index.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const indexPath = process.argv[2];
if (!indexPath) throw new Error('usage: record-live-receipts-v2.ts <index.json>');
const entries = JSON.parse(readFileSync(indexPath, 'utf8')) as { name: string; file: string; note: string }[];

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '../test/fixtures/live-gate-receipts');
mkdirSync(outDir, { recursive: true });

for (const entry of entries) {
  if (!/^[a-z0-9-]+$/.test(entry.name))
    throw new Error(`a fixture name is lower case words and hyphens: ${entry.name}`);
  const receipt: unknown = JSON.parse(readFileSync(resolve(dirname(indexPath), entry.file), 'utf8'));
  assertAnyReceiptShape(receipt);
  const reader = new RecordingChainReader(new GrpcWebChainReader());
  const report = await replay(receipt, { reader });
  if (!report.ok)
    throw new Error(
      `${entry.name} did not replay: ${JSON.stringify(report.checks.filter((c) => c.result === 'fail'))}`,
    );
  const target = resolve(outDir, `${entry.name}.json`);
  writeFileSync(
    target,
    `${JSON.stringify(
      {
        recorded:
          'RECORDED from the live Concordium testnet and Base Sepolia run of the mandate and key-rotation checks. Do not edit by hand.',
        name: entry.name,
        note: entry.note,
        receipt,
        calls: reader.calls,
        liveReplay: { ok: report.ok, checks: report.checks.map((c) => ({ name: c.name, result: c.result })) },
      },
      null,
      2,
    )}\n`,
  );
  console.log(`${entry.name}: ${reader.calls.length} calls, live replay ok (${report.checks.length} checks)`);
}
