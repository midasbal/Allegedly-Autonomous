// A real displacement test with the THROWAWAY accounts of the first investigation only (never the demo agent or demo keys).
//
// Starting state (the first investigation): throwaway key K is Active under the bare eip155 for account A, with agent T1 pointing at it.
// The test: account C submits a fresh binding proof that K signs for C under the bare eip155. One Concordium transaction,
// dry-run first. Before and after, it reads, at one finalized block each:
//   - ownerOfKey and agentByExternalReference for K under the bare eip155 (and under eip155:84532, which it does not touch)
//   - agentOf(T1)
//   - the registry's own list of key records (CIS-8.view): how many records there are, and which ones K and A hold
//   - the gate's verdict for a payment signed by K, under policy acceptNamespaces [eip155] and under the default
// so that "replaced" and "a second record added" can be told apart.
//
//   tsx scripts/displacement-live.ts
// Environment: AA_K_KEY_FILE (K's key file), AA_ACCOUNTS_FILE (the accounts file of the throwaway accounts: only the labels A, B, C, their
// public addresses and C's credential number are used), AA_CONCORDIUM_SEED_FILE, AA_SELLER_PAY_TO, AA_EVIDENCE_DIR.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import {
  NETWORK_CONFIGS,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
  readAgentByExternalReferenceExt,
  readAgentOf,
  readOwnerOfKey,
  readerFromEnv,
  type Hex,
} from '@allegedly-autonomous/core';
import { gateVerdict } from '../src/gate-verdict.js';
import { createOps } from '../src/ops.js';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const registry = NETWORK_CONFIGS.testnet.registry;
const reader = readerFromEnv({});
const kKeyFile = env('AA_K_KEY_FILE');
const k = privateKeyToAccount(readFileSync(kKeyFile, 'utf8').trim() as Hex);
const uncompressed = hexToBytes(k.publicKey);
const compressedHex = bytesToHex(compressPublicKey(uncompressed));
const compressed = [...hexToBytes(compressedHex)].map(String);
const uncompressedList = [...uncompressed].map(String);

// only what is needed from the accounts file: three labels, their public addresses, and C's credential number
const accountsFile = JSON.parse(readFileSync(env('AA_ACCOUNTS_FILE'), 'utf8')) as Record<
  string,
  { address: string; cred: number }
>;
const A = accountsFile['A']!.address;
const B = accountsFile['B']!.address;
const C = accountsFile['C']!.address;
const credC = accountsFile['C']!.cred;
const credA = accountsFile['A']!.cred;
const T1 = '7d06000000000000';
const label = (owner: string): string => (owner === A ? 'A' : owner === B ? 'B' : owner === C ? 'C' : owner);
const evidenceDir = env('AA_EVIDENCE_DIR');
mkdirSync(evidenceDir, { recursive: true });

interface ViewRecord {
  external_key: { key_type: string; namespace: string; public_key: string[] };
  owner: string;
  status: Record<string, unknown>;
}

async function snapshot(name: string) {
  const block = await reader.finalizedBlock();
  const moduleRefKey = await reader.moduleRefAt(registry.keyRegistry, block.hash);
  const out: Record<string, unknown> = { name, block: { height: block.height, hash: block.hash } };
  for (const namespace of ['eip155', 'eip155:84532']) {
    const owner = await readOwnerOfKey(reader, registry, compressedHex, block.hash, namespace);
    const agent = await readAgentByExternalReferenceExt(
      reader,
      registry,
      compressedHex,
      block.hash,
      namespace,
    );
    out[`ownerOfKey[${namespace}]`] =
      owner.record === null ? null : { owner: label(owner.record.owner), status: owner.record.status };
    out[`agentByExternalReference[${namespace}]`] =
      agent.record === null
        ? null
        : {
            tokenId: agent.record.tokenId,
            owner: label(agent.record.owner),
            status: agent.record.status,
            hasExternalReference: agent.record.hasExternalReference,
          };
  }
  const t1 = await readAgentOf(reader, registry, T1, block.hash);
  out['agentOf(T1)'] =
    t1.record === null
      ? null
      : {
          owner: label(t1.record.owner),
          status: t1.record.status,
          hasExternalReference: t1.record.hasExternalReference,
          agentWallet: t1.record.agentWallet === null ? null : label(t1.record.agentWallet),
        };

  // the registry's own list of key records at the same block
  const returnHex = await reader.invoke({
    contract: registry.keyRegistry,
    contractName: 'CIS-8',
    entrypoint: 'view',
    parameterHex: '',
    blockHash: block.hash,
  });
  const view = (await reader.decodeReturn({
    moduleRef: moduleRefKey,
    contractName: 'CIS-8',
    entrypoint: 'view',
    blockHash: block.hash,
    returnHex,
  })) as { by_key: ViewRecord[] };
  const isK = (r: ViewRecord): boolean => {
    const pk = r.external_key.public_key.map(String);
    return (
      JSON.stringify(pk) === JSON.stringify(compressed) ||
      JSON.stringify(pk) === JSON.stringify(uncompressedList)
    );
  };
  out['view.totalKeyRecords'] = view.by_key.length;
  out['view.recordsForK'] = view.by_key.filter(isK).map((r) => ({
    namespace: r.external_key.namespace,
    keyType: r.external_key.key_type,
    owner: label(r.owner),
    status: r.status,
  }));
  out['view.recordsOwnedBy'] = {
    A: view.by_key.filter((r) => r.owner === A).length,
    B: view.by_key.filter((r) => r.owner === B).length,
    C: view.by_key.filter((r) => r.owner === C).length,
  };

  // the gate's verdict for a payment signed by K: under the bare namespace only, and under the default accepted list
  const requirements = {
    scheme: 'exact',
    network: 'eip155:84532',
    asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    amount: '1000',
    payTo: env('AA_SELLER_PAY_TO'),
    maxTimeoutSeconds: 60,
    extra: { name: 'USDC', version: '2' },
  };
  for (const [tag, namespaces] of [
    ['gate[acceptNamespaces=eip155]', ['eip155']],
    ['gate[default acceptNamespaces]', undefined],
  ] as const) {
    const v = await gateVerdict({
      keyFile: kKeyFile,
      requirements,
      mandate: 'off',
      ...(namespaces ? { acceptNamespaces: [...namespaces] } : {}),
      receiptOut: join(
        evidenceDir,
        `${name}-${tag.includes('=') ? 'bare-only' : 'default'}-gate-receipt.json`,
      ),
    });
    out[tag] = {
      accepted: v.accepted,
      reason: v.reason,
      matched: v.matched,
      receiptId: v.receiptId,
      verdict: v.verdict,
    };
  }
  return out;
}

console.log(`K ${k.address}; accounts A ${A}, B ${B}, C ${C}`);
const before = await snapshot('before');
console.log(JSON.stringify(before, null, 2));
// the premise of the test: K is Active under the bare eip155 for A, and nothing has displaced it already
// AA_STEP=rebind (default): C re-binds K. AA_STEP=revoke: the original owner A revokes its agent T1, which was holding the
// reference to K (authorized by the owner of the project, throwaways only). AA_STEP=register: C registers its own agent on K.
const step = process.env['AA_STEP'] ?? 'rebind';
if (step !== 'rebind' && step !== 'revoke' && step !== 'register')
  throw new Error('AA_STEP must be rebind, revoke or register');
const start = before['ownerOfKey[eip155]'] as { owner: string; status: string } | null;
const expectedOwner = step === 'rebind' ? 'A' : 'C';
if (start === null || start.owner !== expectedOwner || start.status !== 'Active')
  throw new Error(
    `K is not Active for ${expectedOwner} under the bare eip155: the premise of this step does not hold, nothing was sent`,
  );

const ops = createOps({
  keyFile: kKeyFile,
  seedFile: env('AA_CONCORDIUM_SEED_FILE'),
  ownerAccount: step === 'revoke' ? A : C,
  ownerCred: step === 'revoke' ? credA : credC,
  namespace: 'eip155',
});
let dry;
let sent;
if (step === 'revoke') {
  // the agent that stands behind K under the bare eip155 must be T1, owned by A: nothing else is ever revoked here
  const agentNow = before['agentByExternalReference[eip155]'] as { tokenId: string; owner: string } | null;
  if (agentNow === null || agentNow.tokenId !== T1 || agentNow.owner !== 'A')
    throw new Error('the agent behind K is not the throwaway T1 of account A: nothing was sent');
  dry = await ops.revoke('throwaway test: the original owner revokes T1', 'eip155', { dryRun: true });
  console.log('dry run:', JSON.stringify(dry));
  if (!('dryRun' in dry) || dry.outcome !== 'success')
    throw new Error('the node would reject it: nothing was sent');
  sent = await ops.revoke('throwaway test: the original owner revokes T1', 'eip155');
} else if (step === 'rebind') {
  const proof = await ops.signProof('eip155', 'displacement test');
  dry = await ops.submitProof(proof, { dryRun: true });
  console.log('dry run:', JSON.stringify(dry));
  if (!('dryRun' in dry) || dry.outcome !== 'success')
    throw new Error('the node would reject it: nothing was sent');
  sent = await ops.submitProof(proof);
} else {
  // C registers its own agent with K (bare eip155) as the external reference, from account C
  dry = await ops.register({ dryRun: true });
  console.log('dry run:', JSON.stringify(dry));
  if (!('dryRun' in dry) || dry.outcome !== 'success')
    throw new Error('the node would reject it: nothing was sent');
  sent = await ops.register();
}
console.log('sent:', JSON.stringify(sent));

const after = await snapshot('after');
console.log(JSON.stringify(after, null, 2));
writeFileSync(
  join(
    evidenceDir,
    step === 'rebind'
      ? 'A-displacement.json'
      : step === 'revoke'
        ? 'A-revoke-original.json'
        : 'A-register-after-revoke.json',
  ),
  `${JSON.stringify({ before, dry, sent, after }, null, 2)}\n`,
);
process.exit(0);
