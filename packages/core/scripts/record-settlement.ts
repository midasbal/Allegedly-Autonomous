// Records the receipt of a real Base Sepolia settlement transaction for the settlement-check tests.
// Usage: AA_EVM_RPC_URL=https://sepolia.base.org pnpm --filter @allegedly-autonomous/core exec tsx scripts/record-settlement.ts <txHash> <payer>
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http } from 'viem';

const rpc = process.env['AA_EVM_RPC_URL'];
const [hash, payer] = process.argv.slice(2);
if (!rpc || !hash || !payer) throw new Error('set AA_EVM_RPC_URL and pass <txHash> <payer>');

const client = createPublicClient({ transport: http(rpc) });
const receipt = await client.getTransactionReceipt({ hash: hash as `0x${string}` });

const out = {
  recorded: 'RECORDED from Base Sepolia. Do not edit by hand.',
  network: 'eip155:84532',
  transactionHash: hash,
  payer,
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  status: receipt.status,
  blockNumber: receipt.blockNumber.toString(),
  logs: receipt.logs.map((l) => ({ address: l.address, topics: l.topics })),
};
const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../test/fixtures/recorded/base-sepolia-settlement.json');
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, JSON.stringify(out, null, 2) + '\n');
console.log(`recorded ${out.logs.length} logs, status ${out.status}, block ${out.blockNumber}`);
