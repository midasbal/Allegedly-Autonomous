// The last question of the takeover experiment. After the takeover (account C holds K's binding and an agent of its own on it), what
// does a seller that pinned K to its ORIGINAL owner A say? The gate runs over the live state with a pin book that holds K
// pinned to A, and over the same state with no pin. Nothing is sent: a signed authorization goes to the gate's verify hook only.
//
//   tsx scripts/displacement-pin-check.ts
// Environment: AA_K_KEY_FILE, AA_ACCOUNTS_FILE, AA_SELLER_PAY_TO, AA_EVIDENCE_DIR.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from '@allegedly-autonomous/core';
import { gateVerdict } from '../src/gate-verdict.js';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const kKeyFile = env('AA_K_KEY_FILE');
const k = privateKeyToAccount(readFileSync(kKeyFile, 'utf8').trim() as Hex);
const accounts = JSON.parse(readFileSync(env('AA_ACCOUNTS_FILE'), 'utf8')) as Record<
  string,
  { address: string }
>;
const A = accounts['A']!.address;
const evidenceDir = env('AA_EVIDENCE_DIR');
mkdirSync(evidenceDir, { recursive: true });

const requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: env('AA_SELLER_PAY_TO'),
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
};
// a pin book as the gate writes it: K pinned to its original owner A, first seen long ago
const dir = mkdtempSync(join(tmpdir(), 'aa-pin-check-'));
const pinBook = join(dir, 'pins.json');
writeFileSync(
  pinBook,
  JSON.stringify({
    [k.address.toLowerCase()]: {
      owner: A,
      token: '7d06000000000000',
      firstReceiptId: 'a'.repeat(64),
      firstSeenUnix: 1_796_000_000,
      updatedUnix: 1_796_000_000,
    },
  }),
);

const out: Record<string, unknown> = {};
for (const [name, pins] of [
  ['no pin', undefined],
  ['pinned to the original owner A', pinBook],
] as const) {
  const v = await gateVerdict({
    keyFile: kKeyFile,
    requirements,
    mandate: 'off',
    acceptNamespaces: ['eip155'],
    ...(pins ? { pinBookPath: pins } : {}),
    receiptOut: join(
      evidenceDir,
      `pin-check-${name.startsWith('no') ? 'no-pin' : 'pinned-to-A'}-receipt.json`,
    ),
  });
  out[name] = {
    accepted: v.accepted,
    reason: v.reason,
    pin: v.pin,
    selected: v.selected,
    receiptId: v.receiptId,
  };
  console.log(name, JSON.stringify(out[name]));
}
writeFileSync(join(evidenceDir, 'pin-check.json'), `${JSON.stringify(out, null, 2)}\n`);
process.exit(0);
