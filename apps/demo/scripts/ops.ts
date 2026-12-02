// Operator tool for the Concordium side of the lifecycle. It never prints a key, a seed or a passcode.
//
//   ops status [--namespace <ns>]
//                  show who owns an EVM key in the registries and which agent stands behind it, under one namespace
//                  (default: the legacy bare eip155)
//   ops set-reference --namespace <ns> [--token <hex>] [--from <ns>]
//                  repoint the owner's Active agent at the key bound under <ns> (CIS-8004.setExternalReference). Refuses
//                  unless the key is Active under <ns> for the owner account.
//   ops revoke-key --namespace <ns> [--dry-run]
//                  revoke the key's binding under one namespace (CIS-8.revoke). It never touches an agent. --dry-run
//                  asks the node to run the update as the owner account and sends nothing.
//   ops bind       bind the EVM key to the owner account in the CIS-8 key registry (legacy namespace; use
//                  `allegedly bind request` and `ops submit-proof` for a CAIP-2 namespace)
//   ops register   register a new agent that carries the bound key as its external reference
//   ops revoke     revoke the active agent that stands behind the key
//   ops submit-proof <proof.json>
//                  the owner's side of `allegedly bind sign`: checks the agent's signed proof and, if every check passes,
//                  sends it to the key registry from the owner account. Needs no key of the agent's.
//
// Environment (every value is a path or an address, never a key):
//   AA_OPS_KEY_FILE          file holding the EVM key to act on (0x-prefixed 32-byte hex); not needed by submit-proof
//   AA_CONCORDIUM_SEED_FILE  file holding the owner wallet's seed phrase (bind, register, revoke)
//   AA_OWNER_ACCOUNT         the owner's Concordium account address (base58)
//   AA_OWNER_CRED            the credential number of that account under the seed (default 0)
import { readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createOps } from '../src/ops.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    namespace: { type: 'string' },
    token: { type: 'string' },
    from: { type: 'string' },
    'dry-run': { type: 'boolean' },
  },
});
const command = positionals[0];
const namespace = values.namespace;
const needNamespace = (): string => {
  if (namespace === undefined)
    throw new Error('give --namespace eip155:<chain id> (or eip155 for the legacy one)');
  return namespace;
};
const keyFile = process.env['AA_OPS_KEY_FILE'];
const seedFile = process.env['AA_CONCORDIUM_SEED_FILE'];
const ownerAccount = process.env['AA_OWNER_ACCOUNT'];
const ops = createOps({
  ...(keyFile ? { keyFile } : {}),
  ...(seedFile ? { seedFile } : {}),
  ...(ownerAccount ? { ownerAccount } : {}),
  ownerCred: Number(process.env['AA_OWNER_CRED'] ?? '0'),
});

if (command === 'status') console.log(JSON.stringify(await ops.status(namespace), null, 2));
else if (command === 'set-reference')
  console.log(
    JSON.stringify(
      await ops.setExternalReference(needNamespace(), {
        ...(values.token !== undefined ? { tokenId: values.token } : {}),
        ...(values.from !== undefined ? { from: values.from } : {}),
      }),
      null,
      2,
    ),
  );
else if (command === 'revoke-key')
  console.log(
    JSON.stringify(await ops.revokeKey(needNamespace(), { dryRun: values['dry-run'] === true }), null, 2),
  );
else if (command === 'bind')
  console.log(JSON.stringify({ bound: ops.evmAddress, ...(await ops.bind()) }, null, 2));
else if (command === 'register')
  console.log(JSON.stringify({ registeredFor: ops.evmAddress, ...(await ops.register()) }, null, 2));
else if (command === 'revoke') console.log(JSON.stringify(await ops.revoke(undefined, namespace), null, 2));
else if (command === 'submit-proof') {
  const path = positionals[1];
  if (!path) throw new Error('usage: ops submit-proof <proof.json>');
  const info = statSync(path);
  if (!info.isFile() || info.size > 16_384)
    throw new Error('the proof must be a regular file of at most 16384 bytes');
  console.log(JSON.stringify(await ops.submitProof(JSON.parse(readFileSync(path, 'utf8'))), null, 2));
} else
  throw new Error(
    'usage: ops <status|bind|register|revoke|set-reference|revoke-key|submit-proof <proof.json>> [--namespace <ns>] [--token <hex>] [--from <ns>]',
  );
