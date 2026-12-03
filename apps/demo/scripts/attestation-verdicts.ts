// Stage 2, pass 3, part D. What the gate says about the attested agent's payment under requirements the seller could have set,
// asked through the gate's verify hook only: the authorization is signed and goes to the hook, never to a facilitator, so
// nothing settles. Each verdict is a receipt, kept so it can be replayed.
//
//   AA_NEW_KEY_FILE=... AA_PRESENTATION_FILE=... AA_SELLER_PAY_TO=0x... AA_EVIDENCE_DIR=... tsx scripts/attestation-verdicts.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AttestationRequirement } from '@allegedly-autonomous/core';
import { gateVerdict } from '../src/gate-verdict.js';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const evidenceDir = env('AA_EVIDENCE_DIR');
mkdirSync(evidenceDir, { recursive: true });
const presentation = JSON.parse(readFileSync(env('AA_PRESENTATION_FILE'), 'utf8')) as unknown;
const requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: env('AA_SELLER_PAY_TO'),
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
};
const base: AttestationRequirement = {
  maxAgeSeconds: 3600,
  statements: [
    { type: 'minAge', years: 18 },
    { type: 'idNotExpired' },
    { type: 'countryIn', countries: ['DE', 'DK', 'FR'] },
  ],
};
const cases: [string, 'record' | 'require', AttestationRequirement][] = [
  ['require-valid-control', 'require', base],
  // the presentation is older than a minute, so a maximum age of 60 seconds is smaller than its age
  ['require-max-age-60', 'require', { ...base, maxAgeSeconds: 60 }],
  // the identity's country is not in this set
  [
    'require-country-excludes',
    'require',
    { ...base, statements: [{ type: 'countryIn', countries: ['DE', 'FR'] }] },
  ],
  [
    'record-country-excludes',
    'record',
    { ...base, statements: [{ type: 'countryIn', countries: ['DE', 'FR'] }] },
  ],
];
const out: Record<string, unknown> = {};
for (const [name, mode, requirement] of cases) {
  const v = await gateVerdict({
    keyFile: env('AA_NEW_KEY_FILE'),
    requirements,
    mandate: 'off',
    attestation: { mode, requirement },
    presentation,
    receiptOut: join(evidenceDir, `${name}-receipt.json`),
  });
  out[name] = {
    accepted: v.accepted,
    reason: v.reason,
    receiptId: v.receiptId,
    status: v.attestation?.status ?? null,
    checks:
      v.attestation?.checks.map((c) => `${c.name}:${c.result}${c.detail ? `(${c.detail})` : ''}`) ?? null,
  };
  console.log(name, JSON.stringify(out[name]));
}
writeFileSync(join(evidenceDir, 'verdicts.json'), `${JSON.stringify(out, null, 2)}\n`);
process.exit(0);
