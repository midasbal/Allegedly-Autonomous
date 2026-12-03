// Re-derives the receipts of the native live fixtures (test/fixtures/live-stage3) in the current receipt shape. The Stage 3 fix
// "no stand-in key record" changed what a native receipt records (the match is an agent-wallet binding with null key fields, the
// selection names the agent's owner), so a receipt made before it is not what the gate would write now. Nothing is invented:
// the same payment, the same pinned block and the same node answers (read again from the live testnet at that block, READ ONLY,
// every call recorded) go through the current resolver, and the body that comes out is the new receipt. It is then replayed
// through the same recording reader, and the fixture is written only if that replay passes.
//
// A receipt whose body does not change keeps its id and its recorder signature. One that changes gets a new id, and the old
// signature cannot hold for it, so it is written unsigned (and without `body.recorder`, which names a signer), with a note and
// `migrated: true`. The ORIGINAL receipts are the files under ~/aa-evidence/stage3 that the seller served.
//
//   tsx scripts/migrate-native-fixtures.ts <name>=<original receipt file> ...
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GrpcWebChainReader,
  canonicalJson,
  receiptId,
  replay,
  resolveV2,
  type ReceiptBodyV2,
  type ReceiptCcdPaymentV2,
  type ReceiptV2,
} from '../src/index.js';
import { reconstructCcdPayload, reconstructCcdRequirements } from '../src/replay-v2.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../test/fixtures/live-stage3');
const NOTE =
  ' Re-derived from the same pinned block and node answers after the native decision was made explicit (the match is an agent-wallet binding with null key fields): the id differs from the live receipt and the recorder signature of the original does not apply.';
for (const spec of process.argv.slice(2)) {
  const [name, file] = spec.split('=');
  if (name === undefined || file === undefined) throw new Error('usage: <name>=<original receipt file>');
  const path = resolve(dir, `${name}.json`);
  const existing = JSON.parse(readFileSync(path, 'utf8')) as { note: string };
  const original = JSON.parse(readFileSync(file, 'utf8')) as ReceiptV2 & { settlement?: unknown };
  const old = original.body;
  const payment = old.payment as ReceiptCcdPaymentV2;
  const recording = new RecordingChainReader(new GrpcWebChainReader());
  const resolution = await resolveV2({
    paymentPayload: reconstructCcdPayload(payment),
    requirements: reconstructCcdRequirements(payment),
    policy: old.policy as never,
    reader: recording,
    nowUnix: Number(old.observedAtUnix),
    ...(old.chain === null ? {} : { block: { ...old.chain.block, finalized: true } }),
    ...(old.recorder !== undefined ? { recorder: old.recorder } : {}),
  });
  const changed = canonicalJson(resolution.body) !== canonicalJson(old);
  const { recorder: _dropped, ...unsigned } = resolution.body;
  const body = (changed ? unsigned : old) as ReceiptBodyV2;
  const receipt = {
    v: '2' as const,
    id: receiptId(body),
    body,
    ...(!changed && original.recorderSignature !== undefined
      ? { recorderSignature: original.recorderSignature }
      : {}),
  } as ReceiptV2;
  const report = await replay(
    {
      ...receipt,
      ...(original.settlement !== undefined ? { settlement: original.settlement } : {}),
    } as ReceiptV2,
    { reader: recording, recorderAccountability: false },
  );
  const failed = report.checks.filter((c) => c.result === 'fail');
  if (failed.length > 0)
    throw new Error(`${name}: the replay failed: ${failed.map((c) => c.name).join(', ')}`);
  const note = existing.note.includes('Re-derived') ? existing.note.split(' Re-derived')[0]! : existing.note;
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        name,
        note: changed ? `${note}${NOTE}` : note,
        recorded: 'RECORDED from Concordium testnet. Do not edit by hand.',
        ...(changed ? { migrated: true } : {}),
        receipt: {
          body: receipt.body,
          ...(receipt.recorderSignature !== undefined
            ? { recorderSignature: receipt.recorderSignature }
            : {}),
          ...(original.settlement !== undefined ? { settlement: original.settlement } : {}),
        },
        calls: recording.calls,
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `${name}: ${changed ? `re-derived (id ${receiptId(old).slice(0, 12)} -> ${receipt.id.slice(0, 12)})` : 'unchanged'}, verdict ${body.verdict.reason}, ${recording.calls.length} recorded calls, replay ok`,
  );
}
if (!existsSync(dir)) throw new Error('no fixtures');
process.exit(0);
