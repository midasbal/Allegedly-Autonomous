// Records the settled receipts of a live run as fixtures. It takes the directory the live test saved receipts into
// (AA_LIVE_SAVE_DIR), replays each receipt against the live Concordium testnet through a RecordingChainReader, fetches
// the Base Sepolia transaction receipt of each settlement, and writes everything under test/fixtures/settled/.
// Usage: AA_EVM_RPC_URL=<Base Sepolia RPC> pnpm --filter @allegedly-autonomous/core exec tsx scripts/record-settled.ts <dir>
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http } from 'viem';
import { GrpcWebChainReader, assertReceiptShape, replay, type Receipt } from '../src/index.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const rpc = process.env['AA_EVM_RPC_URL'] ?? 'https://sepolia.base.org';
const source = process.argv[2];
if (!source) throw new Error('usage: record-settled.ts <directory the live test saved receipts into>');

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../test/fixtures/settled');
mkdirSync(target, { recursive: true });
const client = createPublicClient({ transport: http(rpc) });
const names = readdirSync(source)
  .filter((f) => f.endsWith('.json'))
  .sort();

for (const name of names) {
  const receipt: unknown = JSON.parse(readFileSync(join(source, name), 'utf8'));
  assertReceiptShape(receipt);
  const stem = name.replace(/\.json$/, '');
  writeFileSync(join(target, name), `${JSON.stringify(receipt, null, 2)}\n`);

  // a receipt with a settlement addendum also needs the settlement transaction, recorded from Base Sepolia
  const settlement = (receipt as Receipt).settlement;
  let txRecord: unknown;
  if (settlement !== undefined) {
    const tx = await client.getTransactionReceipt({ hash: settlement.transactionHash as `0x${string}` });
    txRecord = {
      recorded: 'RECORDED from Base Sepolia. Do not edit by hand.',
      network: settlement.network,
      transactionHash: settlement.transactionHash,
      status: tx.status,
      blockNumber: tx.blockNumber.toString(),
      logs: tx.logs.map((l) => ({ address: l.address, topics: l.topics })),
    };
    writeFileSync(join(target, `${stem}.tx.json`), `${JSON.stringify(txRecord, null, 2)}\n`);
  }

  const reader = new RecordingChainReader(new GrpcWebChainReader());
  const report = await replay(receipt, {
    reader,
    ...(settlement === undefined
      ? {}
      : {
          settlementChecker: async (_s, auth) => {
            const { confirmAuthorizationUsed } = await import('../src/settlement.js');
            return confirmAuthorizationUsed(txRecord as Parameters<typeof confirmAuthorizationUsed>[0], auth);
          },
        }),
  });
  const failed = report.checks.filter((c) => c.result === 'fail');
  if (failed.length > 0) throw new Error(`${name} did not replay: ${JSON.stringify(failed)}`);
  writeFileSync(
    join(target, `${stem}.replay-calls.json`),
    `${JSON.stringify({ recorded: 'RECORDED from the live Concordium testnet. Do not edit by hand.', calls: reader.calls }, null, 2)}\n`,
  );
  console.log(
    `${name}: ${reader.calls.length} calls, settlement ${settlement ? 'checked' : 'none'}, replay ok`,
  );
  await new Promise((r) => setTimeout(r, 1500));
}
