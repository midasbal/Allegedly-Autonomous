// Creates ONE new owner account under identity 1 and does NOT fund it: no faucet request is made. Its fees are to be paid by a
// sponsor. It never prints a key, a seed or an identity object.
//
//   tsx scripts/create-owner-account.ts <name> <credential number>          DRY RUN: builds and signs the credential deployment
//                                                                           and prints the address it would create. Sends nothing.
//   tsx scripts/create-owner-account.ts <name> <credential number> --go     sends ONE credential deployment (one testnet
//                                                                           transaction, counted against the budget) and writes
//                                                                           the key to $AA_KEY_OUT_DIR/<name>.key (mode 600).
//
// Environment: AA_CONCORDIUM_SEED_FILE (the wallet seed phrase file), AA_IDENTITY_FILE_1 (the identity object file of identity 1),
// and for --go AA_KEY_OUT_DIR (a directory outside the repository for the new account's key file).
import { join } from 'node:path';
import { credentials } from '@grpc/grpc-js';
import { AccountAddress } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { createThrowawayAccount } from '../src/ops-account.js';

const [name, credText, flag] = process.argv.slice(2);
if (!name || !/^[a-z0-9-]{1,40}$/.test(name) || credText === undefined || !/^[0-9]{1,3}$/.test(credText))
  throw new Error('usage: <name> <credential number> [--go]');
const go = flag === '--go';
const need = (variable: string): string => {
  const value = process.env[variable];
  if (!value) throw new Error(`set ${variable}`);
  return value;
};
const keyOutFile = go ? join(need('AA_KEY_OUT_DIR'), `${name}.key`) : undefined;
const result = await createThrowawayAccount({
  seedFile: need('AA_CONCORDIUM_SEED_FILE'),
  identityFile: need('AA_IDENTITY_FILE_1'),
  identityIndex: 1,
  cred: Number(credText),
  faucet: false,
  ...(keyOutFile !== undefined ? { keyOutFile } : { dryRun: true }),
});
if (!go) {
  console.log(
    `DRY RUN ${name}: would create ${result.address} (identity 1, cred ${credText}). Nothing was sent.`,
  );
} else {
  const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
  const info = await node.getAccountInfo(AccountAddress.fromBase58(result.address));
  console.log(
    `created ${name}: ${result.address} (identity 1, cred ${credText}); credential transaction ${result.credentialTransaction}; balance ${info.accountAmount.microCcdAmount} microCCD; no faucet request was made; key written to ${keyOutFile} (mode 600)`,
  );
}
process.exit(0);
