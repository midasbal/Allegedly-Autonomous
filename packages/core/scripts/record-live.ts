// Records receipts the gate made in live checks, on EITHER rail, with the node responses their replay reads, as fixtures under
// test/fixtures/live-native-rail. Each receipt is replayed against the LIVE testnet through a recording reader; the fixture is written
// only if that replay has no failing check. The replay resolves the recorder's own key too (recorder.accountable), so the fixture
// holds those reads and a test can replay the recorder check offline; pass --no-recorder-check to leave it out (a receipt from a
// recorder that is not bound would only warn). Read only on chain. The settlement check of an EVM receipt needs an EVM endpoint
// and is not part of what is recorded: a fixture holds node responses of the Concordium reads, nothing else.
//
//   tsx scripts/record-live.ts [--no-recorder-check] <name>=<receipt.json>=<note> ...
//
// (This replaces record-live-native.ts, which handled the native rail only and replayed with the recorder check off, so the
// fixtures it wrote could not show the recorder as accountable.)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GrpcWebChainReader, replay, type ReceiptV2 } from '../src/index.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const args = process.argv.slice(2);
const recorderCheck = !args.includes('--no-recorder-check');
const specs = args.filter((a) => a !== '--no-recorder-check');
const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../test/fixtures/live-native-rail');
mkdirSync(dir, { recursive: true });
for (const spec of specs) {
  const [name, file, ...note] = spec.split('=');
  if (name === undefined || file === undefined) throw new Error('usage: <name>=<receipt.json>=<note>');
  const receipt = JSON.parse(readFileSync(file, 'utf8')) as ReceiptV2;
  const recording = new RecordingChainReader(new GrpcWebChainReader());
  const report = await replay(receipt, { reader: recording, recorderAccountability: recorderCheck });
  const failed = report.checks.filter((c) => c.result === 'fail');
  if (failed.length > 0)
    throw new Error(`${name}: the replay failed: ${failed.map((c) => c.name).join(', ')}`);
  const recorder = report.checks.find((c) => c.name === 'recorder.accountable');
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
  console.log(
    `${name}: replay ok (${receipt.body.payment.payloadKind}), ${recording.calls.length} recorded calls, recorder.accountable ${recorder?.result ?? 'not checked'}`,
  );
}
process.exit(0);
