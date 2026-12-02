// Operator tool for the Concordium side of the lifecycle. It never prints a key, a seed or a passcode.
//
// Every command acts under the namespace eip155:<chain id> unless it is told otherwise (the chain is the one in
// AA_PAYMENT_NETWORK, default eip155:84532). The bare legacy namespace eip155 is never a default: it has to be named
// and the flag --legacy-namespace has to be given with it.
//
//   ops status [--namespace <ns>]
//                  show who owns an EVM key in the registries and which agent stands behind it, under one namespace
//   ops set-reference --namespace <ns> (--token <hex> | --from <ns>)
//                  repoint the owner's Active agent at the key bound under <ns> (CIS-8004.setExternalReference). The
//                  agent is named by its token, or by the namespace it stands behind today. Refuses unless the key is
//                  Active under <ns> for the owner account.
//   ops revoke-key --namespace <ns> [--dry-run]
//                  revoke the key's binding under one namespace (CIS-8.revoke). It never touches an agent. --dry-run
//                  asks the node to run the update as the owner account and sends nothing.
//   ops bind [--namespace <ns>]
//                  bind the EVM key to the owner account in the CIS-8 key registry, signing with the key
//   ops register [--namespace <ns>]
//                  register a new agent that carries the key bound under <ns> as its external reference
//   ops revoke [--namespace <ns>]
//                  revoke the active agent that stands behind the key under <ns>
//   ops submit-proof <proof.json>
//                  the owner's side of `allegedly bind sign`: checks the agent's signed proof and, if every check passes,
//                  sends it to the key registry from the owner account. Needs no key of the agent's.
//
// Flags: --legacy-namespace allows the bare eip155 for --namespace or --from, or selects it when no namespace is given.
//
// Environment (every value is a path or an address, never a key):
//   AA_OPS_KEY_FILE          file holding the EVM key to act on (0x-prefixed 32-byte hex); not needed by submit-proof
//   AA_CONCORDIUM_SEED_FILE  file holding the owner wallet's seed phrase (bind, register, revoke)
//   AA_OWNER_ACCOUNT         the owner's Concordium account address (base58)
//   AA_OWNER_CRED            the credential number of that account under the seed (default 0)
//   AA_PAYMENT_NETWORK       the payment chain as eip155:<chain id> (default eip155:84532)
import { readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { LEGACY_NAMESPACE, isNamespace, namespaceForChain } from '@allegedly-autonomous/core';
import { createOps } from '../src/ops.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    namespace: { type: 'string' },
    token: { type: 'string' },
    from: { type: 'string' },
    'dry-run': { type: 'boolean' },
    'legacy-namespace': { type: 'boolean' },
  },
});
const command = positionals[0];
const legacy = values['legacy-namespace'] === true;

/** A namespace argument. The bare legacy one is accepted only with --legacy-namespace. */
const checked = (value: string | undefined, flag: string): string | undefined => {
  if (value === undefined) return undefined;
  if (!isNamespace(value)) throw new Error(`${flag} must be eip155:<chain id>`);
  if (value === LEGACY_NAMESPACE && !legacy)
    throw new Error(
      `${flag} eip155 is the legacy bare namespace: new work uses eip155:<chain id>. Add --legacy-namespace if you really mean it`,
    );
  return value;
};

const paymentNetwork = process.env['AA_PAYMENT_NETWORK'];
const configured =
  paymentNetwork === undefined || paymentNetwork === '' ? namespaceForChain('84532') : paymentNetwork;
if (!isNamespace(configured) || configured === LEGACY_NAMESPACE)
  throw new Error('AA_PAYMENT_NETWORK must be eip155:<chain id>');

const explicit = checked(values.namespace, '--namespace');
if (explicit === undefined && legacy)
  console.error('note: using the legacy bare namespace eip155 (--legacy-namespace)');
const namespace = explicit ?? (legacy ? LEGACY_NAMESPACE : undefined);
const from = checked(values.from, '--from');
const needNamespace = (): string => {
  if (namespace === undefined) throw new Error('give --namespace eip155:<chain id>');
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
  namespace: namespace ?? configured,
});

if (command === 'status') console.log(JSON.stringify(await ops.status(namespace), null, 2));
else if (command === 'set-reference')
  console.log(
    JSON.stringify(
      await ops.setExternalReference(needNamespace(), {
        ...(values.token !== undefined ? { tokenId: values.token } : {}),
        ...(from !== undefined ? { from } : {}),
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
    'usage: ops <status|bind|register|revoke|set-reference|revoke-key|submit-proof <proof.json>> [--namespace <ns>] [--token <hex>] [--from <ns>] [--legacy-namespace]',
  );
