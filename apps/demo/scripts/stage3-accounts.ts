// Operator script for the accounts of the native rail. It never prints a key, a seed or an identity object.
//
//   tsx scripts/stage3-accounts.ts probe
//       READ ONLY. Which credential numbers of identity 0 and 1 already have an account on testnet.
//   tsx scripts/stage3-accounts.ts derive <name> <identityIndex> <cred> <expectedAddress>
//       READ ONLY (writes one file). Derives the signing key of an existing account from the wallet seed, checks that the
//       public key is one the account holds on chain, and writes the key to ~/aa-secrets/stage3/<name>.key (mode 600).
//   tsx scripts/stage3-accounts.ts create <name> <identityIndex> <cred> [--go]
//       Without --go: a DRY RUN. Builds and signs the credential deployment and prints the address it would create. Nothing
//       is sent. With --go: sends ONE credential deployment (one testnet transaction, counted against the budget), asks the
//       faucet for CCD (free), and writes the key to ~/aa-secrets/stage3/<name>.key.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { credentials } from '@grpc/grpc-js';
import { mnemonicToSeedSync } from '@scure/bip39';
import { AccountAddress, ConcordiumHdWallet, CredentialRegistrationId } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { bytesToHex } from '@allegedly-autonomous/core';
import { createThrowawayAccount, writeSecretFile } from '../src/ops-account.js';

const SECRETS = join(homedir(), 'aa-secrets');
const SEED_FILE = join(SECRETS, 'concordium-m0-seed');
const STAGE3 = join(SECRETS, 'stage3');
const IDENTITY_FILES: Record<number, string> = {
  0: join(SECRETS, 'concordium-m0-identity.json'),
  1: join(SECRETS, 'stage0', 'identity1.json'),
};
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const seedHex = (): string => bytesToHex(mnemonicToSeedSync(readFileSync(SEED_FILE, 'utf8').trim()));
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
  writeSecretFile(join(STAGE3, `${name}.key`), `${key.toString('hex')}\n`);
  console.log(
    `derived: the key for ${expected} is one of its on-chain keys; written to ${STAGE3}/${name}.key (mode 600)`,
  );
}

async function create(name: string, identityIndex: number, cred: number, go: boolean): Promise<void> {
  const identityFile = IDENTITY_FILES[identityIndex];
  if (identityFile === undefined) throw new Error('only identity 0 and 1 are held');
  const result = await createThrowawayAccount({
    seedFile: SEED_FILE,
    identityFile,
    cred,
    identityIndex,
    ...(go ? { keyOutFile: join(STAGE3, `${name}.key`) } : { dryRun: true }),
  });
  console.log(
    go
      ? `created ${name}: ${result.address} (identity ${identityIndex}, cred ${cred}); credential transaction ${result.credentialTransaction}; faucet submission ${result.faucetSubmission}; key written to ${STAGE3}/${name}.key (mode 600)`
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
