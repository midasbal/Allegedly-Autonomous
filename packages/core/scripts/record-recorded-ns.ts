// Read only. For every case in test/fixtures/recorded (frozen, recorded for receipt v1 over the bare eip155 namespace),
// reads from the live Concordium testnet what the registries said under eip155:84532 as well, at the SAME historical
// finalized block, and writes the merged recording to test/fixtures/recorded-ns/<name>.json. Where the key was not bound
// under eip155:84532 at that block, the recorded result is the registry's real empty answer. The frozen v1 fixtures are
// not touched.
//
// The gate tests run over these merged recordings when they are asked to use the default two-namespace policy.
//
//   tsx scripts/record-recorded-ns.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readerFromEnv, resolveV2, type BlockInfo } from '../src/index.js';
import type { RecordedCase } from '../test/support/fixtures.js';
import { RecordingChainReader, type RecordedCall } from '../test/support/recorded-reader.js';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '../test/fixtures/recorded');
const target = resolve(here, '../test/fixtures/recorded-ns');
mkdirSync(target, { recursive: true });

const keyOf = (c: RecordedCall): string => `${c.method}:${JSON.stringify(c.args)}`;

for (const file of readdirSync(source)
  .filter((f) => f.endsWith('.json') && f !== 'base-sepolia-settlement.json')
  .sort()) {
  const original = JSON.parse(readFileSync(join(source, file), 'utf8')) as RecordedCase;
  const pinnedBlock = original.calls.find((c) => c.method === 'finalizedBlock')?.result as
    BlockInfo | undefined;
  if (pinnedBlock === undefined) throw new Error(`${file} records no finalized block`);
  const reader = new RecordingChainReader(readerFromEnv({}));
  const block = await reader.blockInfo(pinnedBlock.hash);
  const { verdict, body } = await resolveV2({
    paymentPayload: original.paymentPayload,
    requirements: original.requirements,
    policy: original.policy,
    reader,
    nowUnix: original.nowUnix,
    block,
    ...(original.expectContext !== undefined ? {} : {}),
  });
  // keep every original call, and add only the calls the original did not have
  const have = new Set(original.calls.map(keyOf));
  const added = reader.calls.filter((c) => !have.has(keyOf(c)));
  const merged: RecordedCase = {
    ...original,
    recorded: `${original.recorded} Merged by scripts/record-recorded-ns.ts with the reads of eip155:84532 at the same block.`,
    calls: [...original.calls, ...added],
  };
  writeFileSync(join(target, file), `${JSON.stringify(merged, null, 2)}\n`);
  const matches =
    body.decoded?.matches
      .map((m) => `${m.namespace}:${m.keyStatus ?? '-'}/${m.agentStatus ?? '-'}`)
      .join(' ') ?? 'none';
  console.log(
    `${original.name}: v1 expected ${original.expectReason}, default policy gives ${verdict.reason}; ${added.length} calls added; ${matches}`,
  );
}
