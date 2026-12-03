// Creates ONE new owner account under identity 1 and does NOT fund it: no faucet request is made. Its fees are to be paid by a
// sponsor. It never prints a key, a seed or an identity object.
//
//   tsx scripts/create-owner-account.ts <name> <credential number>          DRY RUN: builds and signs the credential deployment
//                                                                           and prints the address it would create. Sends nothing.
//   tsx scripts/create-owner-account.ts <name> <credential number> --go     sends ONE credential deployment (one testnet
//                                                                           transaction, counted against the budget) and writes
//                                                                           the key to ~/aa-secrets/stage3p2/<name>.key (mode 600).
import { homedir } from 'node:os';
import { join } from 'node:path';
import { credentials } from '@grpc/grpc-js';
import { AccountAddress } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { createThrowawayAccount } from '../src/ops-account.js';

const [name, credText, flag] = process.argv.slice(2);
if (!name || !/^[a-z0-9-]{1,40}$/.test(name) || credText === undefined || !/^[0-9]{1,3}$/.test(credText))
  throw new Error('usage: <name> <credential number> [--go]');
const go = flag === '--go';
const secrets = join(homedir(), 'aa-secrets');
const result = await createThrowawayAccount({
  seedFile: join(secrets, 'concordium-m0-seed'),
  identityFile: join(secrets, 'stage0', 'identity1.json'),
  identityIndex: 1,
  cred: Number(credText),
  faucet: false,
  ...(go ? { keyOutFile: join(secrets, 'stage3p2', `${name}.key`) } : { dryRun: true }),
});
if (!go) {
  console.log(
    `DRY RUN ${name}: would create ${result.address} (identity 1, cred ${credText}). Nothing was sent.`,
  );
} else {
  const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
  const info = await node.getAccountInfo(AccountAddress.fromBase58(result.address));
  console.log(
    `created ${name}: ${result.address} (identity 1, cred ${credText}); credential transaction ${result.credentialTransaction}; balance ${info.accountAmount.microCcdAmount} microCCD; no faucet request was made; key written to ${secrets}/stage3p2/${name}.key (mode 600)`,
  );
}
process.exit(0);
