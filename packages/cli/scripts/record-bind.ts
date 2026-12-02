// Records the real Concordium testnet reads behind `allegedly bind status` and `allegedly bind verify --chain`, so the
// offline tests can replay them. The fixtures are RECORDED from the live testnet; nothing is edited by hand.
// Usage: pnpm --filter @allegedly-autonomous/cli exec tsx scripts/record-bind.ts
// It uses the proof of the M0c vector (a public key the registry accepted) and the public test key 0x01 repeated.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GrpcWebChainReader } from '@allegedly-autonomous/core';
import { run, type CliContext } from '../src/index.js';
import { RecordingChainReader } from '../../core/test/support/recorded-reader.js';

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../test/fixtures/bind');
mkdirSync(target, { recursive: true });

const vectors = JSON.parse(
  readFileSync(resolve(here, '../../../spec/vectors/binding-proof-v1.vectors.json'), 'utf8'),
) as { vectors: { name: string; proof: unknown }[] };
const m0c = vectors.vectors.find((v) => v.name === 'valid-accepted-by-testnet-in-m0c')!.proof;
writeFileSync(join(target, 'm0c-proof.json'), `${JSON.stringify(m0c, null, 2)}\n`);

const work = mkdtempSync(join(tmpdir(), 'allegedly-record-bind-'));
// The public test key 0x01 repeated. It is not a secret and holds nothing.
const keyFile = join(work, 'key');
writeFileSync(keyFile, `0x${'01'.repeat(32)}\n`, { mode: 0o600 });
const m0cFile = join(work, 'm0c-proof.json');
writeFileSync(m0cFile, JSON.stringify(m0c));

async function scenario(name: string, args: string[]): Promise<void> {
  const reader = new RecordingChainReader(new GrpcWebChainReader());
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    env: {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: async (p) => readFileSync(p, 'utf8'),
    writeText: async () => undefined,
    makeReader: () => reader,
  };
  const code = await run(args, ctx);
  writeFileSync(
    join(target, `${name}.calls.json`),
    `${JSON.stringify({ recorded: 'RECORDED from the live Concordium testnet. Do not edit by hand.', calls: reader.calls }, null, 2)}\n`,
  );
  writeFileSync(join(target, `${name}.output.txt`), out.join(''));
  console.log(`${name}: exit ${code}, ${reader.calls.length} calls`);
  await new Promise((r) => setTimeout(r, 1500));
}

try {
  await scenario('m0c-status', ['bind', 'status', '--proof', m0cFile]);
  await scenario('m0c-verify-chain', ['bind', 'verify', m0cFile, '--chain']);
  await scenario('key-0x01-status', ['bind', 'status', '--key-file', keyFile]);
} finally {
  rmSync(work, { recursive: true, force: true });
}
