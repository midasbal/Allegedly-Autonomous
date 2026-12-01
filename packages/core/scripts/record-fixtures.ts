// Records real Concordium testnet responses for the resolver and replay tests.
//
// Usage: AA_SECRETS_DIR=<private key directory> AA_RECORDER_KEY_FILE=<recorder key file> pnpm --filter @allegedly-autonomous/core record
//
// Each case builds a real x402 EVM exact payment (EIP-3009, Base Sepolia USDC) from a throwaway key,
// resolves it against the live testnet through a RecordingChainReader, replays the resulting receipt,
// and writes test/fixtures/recorded/<case>.json. No payment is settled. Key files are read from the
// directory named by AA_SECRETS_DIR and are never written into the repository.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import {
  GrpcWebChainReader,
  finalizeReceipt,
  replay,
  resolve,
  type Hex,
  type Policy,
  type X402Requirements,
} from '../src/index.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const requiredEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const secrets = requiredEnv('AA_SECRETS_DIR');

const OWNER_A = '3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV';
const requirements: X402Requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '10000',
  payTo: '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f',
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
};
const base: Policy = { id: 'recorded', version: '1', allowedNetworks: ['eip155:84532'] };

interface Case {
  name: string;
  /** Key file name under AA_SECRETS_DIR, or null for a freshly generated stranger key. */
  keyFile: string | null;
  expect: string;
  pin?: Policy['pin'];
  expectContext?: string;
}

const cases: Case[] = [
  { name: 'accountable', keyFile: 'base-sepolia-payer.key', expect: 'accountable' },
  { name: 'key-not-bound', keyFile: null, expect: 'key_not_bound' },
  { name: 'key-revoked', keyFile: 'evm-m0b-tax-keyrev.key', expect: 'key_revoked' },
  { name: 'unlinked-key', keyFile: 'evm-m0b-tax-unlinked.key', expect: 'key_bound_no_active_agent' },
  { name: 'agent-revoked', keyFile: 'evm-m0b-tax-agentrev.key', expect: 'key_bound_no_active_agent' },
  { name: 'agent-transferred', keyFile: 'evm-m0b-tax-transfer.key', expect: 'key_bound_no_active_agent' },
  { name: 'owner-mismatch', keyFile: 'evm-m0b-sec.key', expect: 'owner_mismatch' },
  {
    name: 'pin-mismatch-owner',
    keyFile: 'evm-m0c-thief.key',
    expect: 'pin_mismatch',
    pin: { expectedOwner: OWNER_A },
  },
  {
    name: 'pin-mismatch-token',
    keyFile: 'evm-m0c-thief.key',
    expect: 'pin_mismatch',
    pin: { expectedToken: '5106000000000000' },
    expectContext: 'revoked',
  },
  {
    name: 'context-revoked',
    keyFile: 'evm-m0b-tax-unlinked.key',
    expect: 'key_bound_no_active_agent',
    pin: { expectedOwner: OWNER_A, expectedToken: '5406000000000000' },
    expectContext: 'revoked',
  },
  {
    name: 'context-transferred',
    keyFile: 'evm-m0b-tax-unlinked.key',
    expect: 'key_bound_no_active_agent',
    pin: { expectedOwner: OWNER_A, expectedToken: '5506000000000000' },
    expectContext: 'transferred',
  },
  {
    name: 'context-unlinked',
    keyFile: 'evm-m0b-tax-unlinked.key',
    expect: 'key_bound_no_active_agent',
    pin: { expectedOwner: OWNER_A, expectedToken: '5306000000000000' },
    expectContext: 'unlinked',
  },
];

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolvePath(here, '../test/fixtures/recorded');
mkdirSync(outDir, { recursive: true });

const recorder = privateKeyToAccount(readFileSync(requiredEnv('AA_RECORDER_KEY_FILE'), 'utf8').trim() as Hex);

for (const c of cases) {
  const keyPath = c.keyFile ? join(secrets, c.keyFile) : null;
  if (keyPath && !existsSync(keyPath)) throw new Error(`missing key file ${c.keyFile}`);
  const account = privateKeyToAccount(
    (keyPath ? readFileSync(keyPath, 'utf8').trim() : generatePrivateKey()) as Hex,
  );
  const created = await new ExactEvmScheme(account).createPaymentPayload(2, requirements as never);
  const paymentPayload = { x402Version: 2, accepted: requirements, payload: created.payload };
  const policy: Policy = c.pin ? { ...base, pin: c.pin } : base;
  const nowUnix = Math.floor(Date.now() / 1000);

  const reader = new RecordingChainReader(new GrpcWebChainReader());
  const resolution = await resolve({
    paymentPayload,
    requirements,
    policy,
    reader,
    nowUnix,
    recorder: { address: recorder.address },
  });
  if (resolution.verdict.reason !== c.expect) {
    throw new Error(
      `${c.name}: expected ${c.expect} but the live chain gave ${JSON.stringify(resolution.verdict)}`,
    );
  }
  if (c.expectContext && resolution.body.context?.classification !== c.expectContext) {
    throw new Error(
      `${c.name}: expected context ${c.expectContext} but got ${JSON.stringify(resolution.body.context)}`,
    );
  }
  const receipt = await finalizeReceipt(resolution.body, {
    recorder: { address: recorder.address, signMessage: (message) => recorder.signMessage({ message }) },
  });
  const report = await replay(receipt, { reader });
  if (!report.ok)
    throw new Error(
      `${c.name}: the receipt did not replay: ${JSON.stringify(report.checks.filter((k) => k.result === 'fail'))}`,
    );

  writeFileSync(
    join(outDir, `${c.name}.json`),
    JSON.stringify(
      {
        recorded: 'RECORDED from the live Concordium testnet. Do not edit by hand.',
        name: c.name,
        expectReason: c.expect,
        ...(c.expectContext ? { expectContext: c.expectContext } : {}),
        nowUnix,
        requirements,
        paymentPayload,
        policy,
        recorderAddress: recorder.address,
        calls: reader.calls,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(
    `${c.name.padEnd(22)} ${resolution.verdict.reason}${resolution.body.context ? ` (context ${resolution.body.context.classification})` : ''}, ${reader.calls.length} recorded calls`,
  );
}
