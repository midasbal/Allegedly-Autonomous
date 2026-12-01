// Builds a real x402 EVM exact payment (EIP-3009, Base Sepolia USDC) from an EVM key, WITHOUT settling it,
// and writes payment.json and requirements.json for the CLI.
//
// Required environment variables:
//   AA_PAYER_KEY_FILE  file holding the EVM key (0x-prefixed 32-byte hex), kept outside the repository
//   AA_OUT_DIR         directory to write payment.json and requirements.json into
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import type { Hex, X402Requirements } from '../src/index.js';

const keyFile = process.env['AA_PAYER_KEY_FILE'];
const outDir = process.env['AA_OUT_DIR'];
if (!keyFile || !outDir) throw new Error('set AA_PAYER_KEY_FILE and AA_OUT_DIR');

const requirements: X402Requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '10000',
  payTo: '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f',
  maxTimeoutSeconds: 600,
  extra: { name: 'USDC', version: '2' },
};

const account = privateKeyToAccount(readFileSync(keyFile, 'utf8').trim() as Hex);
const created = await new ExactEvmScheme(account).createPaymentPayload(2, requirements as never);
const paymentPayload = { x402Version: 2, accepted: requirements, payload: created.payload };

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'payment.json'), JSON.stringify(paymentPayload, null, 2) + '\n');
writeFileSync(join(outDir, 'requirements.json'), JSON.stringify(requirements, null, 2) + '\n');
console.log(`payer ${account.address}: wrote payment.json and requirements.json to ${outDir} (not settled)`);
