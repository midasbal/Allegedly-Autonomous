// Operator script for the accounts of the native rail. It never prints a key, a seed or an identity object.
//
//   tsx scripts/native-rail-accounts.ts probe
//       READ ONLY. Which credential numbers of identity 0 and 1 already have an account on testnet.
//   tsx scripts/native-rail-accounts.ts derive <name> <identityIndex> <cred> <expectedAddress>
//       READ ONLY (writes one file). Derives the signing key of an existing account from the wallet seed, checks that the
//       public key is one the account holds on chain, and writes the key to $AA_KEY_OUT_DIR/<name>.key (mode 600).
//   tsx scripts/native-rail-accounts.ts create <name> <identityIndex> <cred> [--go]
//       Without --go: a DRY RUN. Builds and signs the credential deployment and prints the address it would create. Nothing
//       is sent. With --go: sends ONE credential deployment (one testnet transaction, counted against the budget), asks the
//       faucet for CCD (free), and writes the key to $AA_KEY_OUT_DIR/<name>.key.
//
// Environment: AA_CONCORDIUM_SEED_FILE (the wallet seed phrase file), AA_IDENTITY_FILE_0 and AA_IDENTITY_FILE_1 (the identity
// object files of identity 0 and 1), AA_KEY_OUT_DIR (a directory outside the repository for new key files).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { credentials } from '@grpc/grpc-js';
import { mnemonicToSeedSync } from '@scure/bip39';
import { AccountAddress, ConcordiumHdWallet, CredentialRegistrationId } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { bytesToHex } from '@allegedly-autonomous/core';
import { createThrowawayAccount, writeSecretFile } from '../src/ops-account.js';

const need = (variable: string): string => {
  const value = process.env[variable];
  if (!value) throw new Error(`set ${variable}`);
  return value;
};
const IDENTITY_FILE_VARIABLES: Record<number, string> = { 0: 'AA_IDENTITY_FILE_0', 1: 'AA_IDENTITY_FILE_1' };
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const seedHex = (): string =>
  bytesToHex(mnemonicToSeedSync(readFileSync(need('AA_CONCORDIUM_SEED_FILE'), 'utf8').trim()));
const [command, ...rest] = process.argv.slice(2);

async function probe(): Promise<void> {
  const parameters = await node.getCryptographicParameters();
  const wallet = ConcordiumHdWallet.fromHex(seedHex(), 'Testnet');
  for (const identityIndex of [0, 1]) {
    const taken: string[] = [];
    for (let cred = 0; cred < 24; cred++) {
      const credId = wallet
        .getCredentialId(0, identityIndex, cred, {
          onChainCommitmentKey: (parameters as { onChainCommitmentKey: string }).onChainCommitmentKey,
        })
        .toString('hex');
      try {
        const info = await node.getAccountInfo(CredentialRegistrationId.fromHexString(credId));
        taken.push(`${cred}=${info.accountAddress.address}`);
      } catch {
        // no account for this credential number
      }
    }
    console.log(`identity ${identityIndex}: ${taken.length === 0 ? 'none' : taken.join(' ')}`);
  }
}

async function derive(name: string, identityIndex: number, cred: number, expected: string): Promise<void> {
  const wallet = ConcordiumHdWallet.fromHex(seedHex(), 'Testnet');
  const key = wallet.getAccountSigningKey(0, identityIndex, cred);
  const publicKey = wallet.getAccountPublicKey(0, identityIndex, cred).toString('hex');
  const info = await node.getAccountInfo(AccountAddress.fromBase58(expected));
  const held = Object.values(info.accountCredentials).flatMap((c) =>
    Object.values(
      (c.value.contents as { credentialPublicKeys: { keys: Record<string, { verifyKey: string }> } })
        .credentialPublicKeys.keys,
    ).map((k) => k.verifyKey),
  );
  if (!held.includes(publicKey)) throw new Error(`the derived key is not one of the keys of ${expected}`);
  const keyFile = join(need('AA_KEY_OUT_DIR'), `${name}.key`);
  writeSecretFile(keyFile, `${key.toString('hex')}\n`);
  console.log(
    `derived: the key for ${expected} is one of its on-chain keys; written to ${keyFile} (mode 600)`,
  );
}

async function create(name: string, identityIndex: number, cred: number, go: boolean): Promise<void> {
  const identityVariable = IDENTITY_FILE_VARIABLES[identityIndex];
  if (identityVariable === undefined) throw new Error('only identity 0 and 1 are held');
  const keyOutFile = go ? join(need('AA_KEY_OUT_DIR'), `${name}.key`) : undefined;
  const result = await createThrowawayAccount({
    seedFile: need('AA_CONCORDIUM_SEED_FILE'),
    identityFile: need(identityVariable),
    cred,
    identityIndex,
    ...(keyOutFile !== undefined ? { keyOutFile } : { dryRun: true }),
  });
  console.log(
    go
      ? `created ${name}: ${result.address} (identity ${identityIndex}, cred ${cred}); credential transaction ${result.credentialTransaction}; faucet submission ${result.faucetSubmission}; key written to ${keyOutFile} (mode 600)`
      : `DRY RUN ${name}: would create ${result.address} (identity ${identityIndex}, cred ${cred}). Nothing was sent.`,
  );
}

if (command === 'probe') await probe();
else if (command === 'derive' && rest.length === 4)
  await derive(rest[0]!, Number(rest[1]), Number(rest[2]), rest[3]!);
else if (command === 'create' && (rest.length === 3 || (rest.length === 4 && rest[3] === '--go')))
  await create(rest[0]!, Number(rest[1]), Number(rest[2]), rest[3] === '--go');
else {
  console.error(
    'usage: probe | derive <name> <identityIndex> <cred> <address> | create <name> <identityIndex> <cred> [--go]',
  );
  process.exitCode = 2;
}
process.exit(process.exitCode ?? 0);
