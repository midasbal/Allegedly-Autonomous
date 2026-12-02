// Operator tool for the Concordium side of the lifecycle. It never prints a key, a seed or a passcode.
//
//   ops status     show who owns an EVM key in the registries and which agent stands behind it
//   ops bind       bind the EVM key to the owner account in the CIS-8 key registry
//   ops register   register a new agent that carries the bound key as its external reference
//   ops revoke     revoke the active agent that stands behind the key
//
// Environment (every value is a path or an address, never a key):
//   AA_OPS_KEY_FILE          file holding the EVM key to act on (0x-prefixed 32-byte hex)
//   AA_CONCORDIUM_SEED_FILE  file holding the owner wallet's seed phrase (bind, register, revoke)
//   AA_OWNER_ACCOUNT         the owner's Concordium account address (base58)
//   AA_OWNER_CRED            the credential number of that account under the seed (default 0)
import { parseArgs } from 'node:util';
import { createOps } from '../src/ops.js';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};

const { positionals } = parseArgs({ allowPositionals: true });
const command = positionals[0];
const seedFile = process.env['AA_CONCORDIUM_SEED_FILE'];
const ownerAccount = process.env['AA_OWNER_ACCOUNT'];
const ops = createOps({
  keyFile: env('AA_OPS_KEY_FILE'),
  ...(seedFile ? { seedFile } : {}),
  ...(ownerAccount ? { ownerAccount } : {}),
  ownerCred: Number(process.env['AA_OWNER_CRED'] ?? '0'),
});

if (command === 'status') console.log(JSON.stringify(await ops.status(), null, 2));
else if (command === 'bind')
  console.log(JSON.stringify({ bound: ops.evmAddress, ...(await ops.bind()) }, null, 2));
else if (command === 'register')
  console.log(JSON.stringify({ registeredFor: ops.evmAddress, ...(await ops.register()) }, null, 2));
else if (command === 'revoke') console.log(JSON.stringify(await ops.revoke(), null, 2));
else throw new Error('usage: ops <status|bind|register|revoke>');
