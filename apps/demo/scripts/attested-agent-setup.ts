// Stage 2, pass 3, part D, setup. Account D (a Stage 0 throwaway with an identity that has attributes) gets an agent of its own on a
// NEW EVM key: the key signs a binding proof for D, D submits it (key bound under eip155:84532), and D registers an agent whose
// external reference is that key. Every transaction is a dry run on the node first, and nothing is sent if the dry run is rejected.
//
//   AA_STEP=bind      the key signs, D submits the binding        (1 Concordium transaction)
//   AA_STEP=register  D registers the agent on the key            (1 Concordium transaction)
//   AA_STEP=status    reads only: what the registries hold for the key now
//
// Environment (paths and a label only; no key, seed or secret is read into the output):
//   AA_NEW_KEY_FILE  the new key's file       AA_STAGE0_ACCOUNTS  the throwaway accounts file       AA_ACCOUNT_LABEL  D
//   AA_CONCORDIUM_SEED_FILE  the wallet seed phrase file       AA_EVIDENCE_DIR  where to write the evidence
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createOps } from '../src/ops.js';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const accounts = JSON.parse(readFileSync(env('AA_STAGE0_ACCOUNTS'), 'utf8')) as Record<
  string,
  { address: string; cred: number; identityIndex: number }
>;
const account = accounts[env('AA_ACCOUNT_LABEL')];
if (account === undefined) throw new Error('no such account in the accounts file');
const evidenceDir = env('AA_EVIDENCE_DIR');
mkdirSync(evidenceDir, { recursive: true });

const ops = createOps({
  keyFile: env('AA_NEW_KEY_FILE'),
  seedFile: env('AA_CONCORDIUM_SEED_FILE'),
  ownerAccount: account.address,
  ownerCred: account.cred,
  ownerIdentity: account.identityIndex,
  namespace: 'eip155:84532',
});
const step = process.env['AA_STEP'] ?? 'status';
const save = (name: string, value: unknown): void =>
  writeFileSync(join(evidenceDir, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);

if (step === 'status') {
  const status = await ops.status();
  console.log(JSON.stringify(status, null, 2));
  save('status', status);
} else if (step === 'bind') {
  const proof = await ops.signProof('eip155:84532', 'attested agent');
  const dry = await ops.submitProof(proof, { dryRun: true });
  console.log('dry run:', JSON.stringify(dry));
  if (!('dryRun' in dry) || dry.outcome !== 'success')
    throw new Error('the node would reject it: nothing was sent');
  const sent = await ops.submitProof(proof);
  console.log('sent:', JSON.stringify(sent));
  save('bind', { dry, sent });
} else if (step === 'register') {
  const dry = await ops.register({ dryRun: true });
  console.log('dry run:', JSON.stringify(dry));
  if (!('dryRun' in dry) || dry.outcome !== 'success')
    throw new Error('the node would reject it: nothing was sent');
  const sent = await ops.register();
  console.log('sent:', JSON.stringify(sent));
  save('register', { dry, sent });
} else {
  throw new Error('AA_STEP must be bind, register or status');
}
process.exit(0);
