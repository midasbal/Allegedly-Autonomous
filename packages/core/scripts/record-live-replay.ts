// Replays a receipt against the live node through a RecordingChainReader and saves the recorded calls,
// so the replay can be repeated offline in the tests.
// Usage: pnpm --filter @allegedly-autonomous/core exec tsx scripts/record-live-replay.ts <receipt.json> <out calls.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { GrpcWebChainReader, assertReceiptShape, replay } from '../src/index.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const [receiptPath, outPath] = process.argv.slice(2);
if (!receiptPath || !outPath) throw new Error('usage: record-live-replay.ts <receipt.json> <out calls.json>');

const receipt: unknown = JSON.parse(readFileSync(receiptPath, 'utf8'));
assertReceiptShape(receipt);
const reader = new RecordingChainReader(new GrpcWebChainReader());
const report = await replay(receipt, { reader });
if (!report.ok)
  throw new Error(
    `the receipt did not replay: ${JSON.stringify(report.checks.filter((c) => c.result === 'fail'))}`,
  );
writeFileSync(
  outPath,
  JSON.stringify(
    { recorded: 'RECORDED from the live Concordium testnet. Do not edit by hand.', calls: reader.calls },
    null,
    2,
  ) + '\n',
);
console.log(`recorded ${reader.calls.length} calls; replay ok`);
