// Records the real Concordium testnet reads that warmRegistryReads makes, as a fixture for the offline test.
// Usage: pnpm --filter @allegedly-autonomous/core exec tsx scripts/record-warmup.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GrpcWebChainReader, TESTNET_REGISTRY, warmRegistryReads } from '../src/index.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../test/fixtures/warmup');
mkdirSync(target, { recursive: true });

const reader = new RecordingChainReader(new GrpcWebChainReader());
const result = await warmRegistryReads(reader, TESTNET_REGISTRY);
writeFileSync(
  join(target, 'warmup.calls.json'),
  `${JSON.stringify({ recorded: 'RECORDED from the live Concordium testnet. Do not edit by hand.', block: result.block, calls: reader.calls }, null, 2)}\n`,
);
console.log(`recorded ${reader.calls.length} calls at height ${result.block.height}`);
