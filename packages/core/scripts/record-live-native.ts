// Records the receipts the gate made in the Stage 3 live checks of the native rail, with the node responses their replay reads, as
// fixtures under test/fixtures/live-stage3. Each receipt is replayed against the LIVE testnet through a recording reader; the
// fixture is written only if that replay passes (a warning for the recorder's own key is expected: it is not an accountable
// agent). Read only on chain.
//
//   tsx scripts/record-live-native.ts <name>=<receipt.json>=<note> ...
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GrpcWebChainReader, replay, type ReceiptV2 } from '../src/index.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../test/fixtures/live-stage3');
mkdirSync(dir, { recursive: true });
for (const spec of process.argv.slice(2)) {
  const [name, file, ...note] = spec.split('=');
  if (name === undefined || file === undefined) throw new Error('usage: <name>=<receipt.json>=<note>');
  const receipt = JSON.parse(readFileSync(file, 'utf8')) as ReceiptV2;
  const recording = new RecordingChainReader(new GrpcWebChainReader());
  const report = await replay(receipt, { reader: recording, recorderAccountability: false });
  const failed = report.checks.filter((c) => c.result === 'fail');
  if (failed.length > 0)
    throw new Error(`${name}: the replay failed: ${failed.map((c) => c.name).join(', ')}`);
  writeFileSync(
    resolve(dir, `${name}.json`),
    `${JSON.stringify(
      {
        name,
        note: note.join('='),
        recorded: 'RECORDED from Concordium testnet. Do not edit by hand.',
        receipt: {
          body: receipt.body,
          ...(receipt.recorderSignature !== undefined
            ? { recorderSignature: receipt.recorderSignature }
            : {}),
          ...(receipt.settlement !== undefined ? { settlement: receipt.settlement } : {}),
        },
        calls: recording.calls,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`${name}: replay ok, ${recording.calls.length} recorded calls`);
}
process.exit(0);
