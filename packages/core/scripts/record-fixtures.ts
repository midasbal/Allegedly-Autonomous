// Records real Concordium testnet responses for the resolver and replay tests.
//
// Usage: AA_FIXTURE_KEYS=<key map file> AA_RECORDER_KEY_FILE=<recorder key file> pnpm --filter @allegedly-autonomous/core record
//
// Each case builds a real x402 EVM exact payment (EIP-3009, Base Sepolia USDC) from a throwaway key,
// resolves it against the live testnet through a RecordingChainReader, replays the resulting receipt,
// and writes test/fixtures/recorded/<case>.json. No payment is settled.
//
// The throwaway keys are named by ROLE (see KeyRole). A JSON file, named by AA_FIXTURE_KEYS and kept outside the repository,
// maps each role to the path of a key file: its shape is in scripts/fixture-keys.example.json. No key file is ever written
// into the repository.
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

/** What each throwaway key stands for in the registries at the time of recording. */
const KEY_ROLES = [
  'payer', // bound to an Active agent
  'revoked-key', // its binding was revoked
  'unlinked-key', // bound, with no agent that stands behind it
  'revoked-agent-key', // the agent behind it was revoked
  'transferred-agent-key', // the agent behind it was transferred to another owner
  'other-owner-key', // bound to an owner other than the agent's owner
  'thief-key', // bound under another owner than the one a pin expects
] as const;
type KeyRole = (typeof KEY_ROLES)[number];
const keyMapFile = requiredEnv('AA_FIXTURE_KEYS');
const keyMap = JSON.parse(readFileSync(keyMapFile, 'utf8')) as Partial<Record<KeyRole, string>>;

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
  /** The role of the key (its file is in the AA_FIXTURE_KEYS map), or null for a freshly generated stranger key. */
  keyRole: KeyRole | null;
  expect: string;
  pin?: Policy['pin'];
  expectContext?: string;
}

const cases: Case[] = [
  { name: 'accountable', keyRole: 'payer', expect: 'accountable' },
  { name: 'key-not-bound', keyRole: null, expect: 'key_not_bound' },
  { name: 'key-revoked', keyRole: 'revoked-key', expect: 'key_revoked' },
  { name: 'unlinked-key', keyRole: 'unlinked-key', expect: 'key_bound_no_active_agent' },
  { name: 'agent-revoked', keyRole: 'revoked-agent-key', expect: 'key_bound_no_active_agent' },
  { name: 'agent-transferred', keyRole: 'transferred-agent-key', expect: 'key_bound_no_active_agent' },
  { name: 'owner-mismatch', keyRole: 'other-owner-key', expect: 'owner_mismatch' },
  {
    name: 'pin-mismatch-owner',
    keyRole: 'thief-key',
    expect: 'pin_mismatch',
    pin: { expectedOwner: OWNER_A },
  },
  {
    name: 'pin-mismatch-token',
    keyRole: 'thief-key',
    expect: 'pin_mismatch',
    pin: { expectedToken: '5106000000000000' },
    expectContext: 'revoked',
  },
  {
    name: 'context-revoked',
    keyRole: 'unlinked-key',
    expect: 'key_bound_no_active_agent',
    pin: { expectedOwner: OWNER_A, expectedToken: '5406000000000000' },
    expectContext: 'revoked',
  },
  {
    name: 'context-transferred',
    keyRole: 'unlinked-key',
    expect: 'key_bound_no_active_agent',
    pin: { expectedOwner: OWNER_A, expectedToken: '5506000000000000' },
    expectContext: 'transferred',
  },
  {
    name: 'context-unlinked',
    keyRole: 'unlinked-key',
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
  const keyPath = c.keyRole ? (keyMap[c.keyRole] ?? null) : null;
  if (c.keyRole && keyPath === null)
    throw new Error(`no key file for the role ${c.keyRole}: add it to the file named by AA_FIXTURE_KEYS`);
  if (keyPath && !existsSync(keyPath))
    throw new Error(`the key file of the role ${c.keyRole} does not exist`);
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
