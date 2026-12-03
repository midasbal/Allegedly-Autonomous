// Creates a throwaway Concordium testnet account under the operator's wallet seed, and funds it from the testnet
// faucet. For live tests and demos only: it needs the seed and the identity object, so it is operator code, like ops.ts.
// Nothing here prints or returns a key, a seed or a passcode.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { credentials } from '@grpc/grpc-js';
import { mnemonicToSeedSync } from '@scure/bip39';
import {
  AccountAddress,
  ConcordiumHdWallet,
  TransactionExpiry,
  createCredentialPayload,
  getAccountAddress,
  serializeCredentialDeploymentPayload,
  signCredentialTransaction,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { bytesToHex } from '@allegedly-autonomous/core';

/** Writes a secret to a new file: mode 600, in a directory of mode 700. Refuses to overwrite one. Never logs the content. */
export function writeSecretFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { mode: 0o600, flag: 'wx' });
}

const WALLET_PROXY = 'https://wallet-proxy.testnet.concordium.com';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface ThrowawayAccount {
  /** The new account's address (base58). */
  address: string;
  /** The credential number it was made under. Pass it as the owner credential to ops. */
  cred: number;
  credentialTransaction: string;
  faucetSubmission: string;
}

/**
 * Deploys a credential for `cred` (a number not used before under this seed and identity), then asks the faucet for
 * testnet CCD and waits until the balance shows. It does not retry a failed deployment.
 */
export async function createThrowawayAccount(config: {
  seedFile: string;
  identityFile: string;
  cred: number;
  /** Which identity of the seed the credential is made under, and so which identity object `identityFile` holds. Default 0. */
  identityIndex?: number;
  /**
   * Builds and signs the credential deployment and derives the address, then stops before anything is sent: no transaction,
   * no faucet request. The result has an empty credentialTransaction and faucetSubmission.
   */
  dryRun?: boolean;
  /** Where to write the new account's signing key (hex, mode 600, in a directory of mode 700). It is never printed. */
  keyOutFile?: string;
  /**
   * Whether to ask the faucet for CCD after the credential is deployed. Default true. With false the account is created and
   * holds nothing: an owner whose fees are paid by a sponsor needs no CCD.
   */
  faucet?: boolean;
}): Promise<ThrowawayAccount> {
  const identityIndex = config.identityIndex ?? 0;
  const seedHex = bytesToHex(mnemonicToSeedSync(readFileSync(config.seedFile, 'utf8').trim()));
  const idObject: unknown = JSON.parse(readFileSync(config.identityFile, 'utf8'));
  const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());

  const providers = (await (await fetch(`${WALLET_PROXY}/v1/ip_info`)).json()) as {
    ipInfo: { ipIdentity: number };
    arsInfos: unknown;
  }[];
  const provider = providers.find((p) => p.ipInfo.ipIdentity === 0);
  if (provider === undefined) throw new Error('the identity provider was not listed by the wallet proxy');
  const parameters = await node.getCryptographicParameters();
  const globalContext = (parameters as { value?: unknown }).value ?? parameters;

  const expiry = TransactionExpiry.futureMinutes(10);
  const payload = createCredentialPayload(
    {
      ipInfo: provider.ipInfo,
      globalContext,
      arsInfos: provider.arsInfos,
      idObject,
      revealedAttributes: [],
      credNumber: config.cred,
      seedAsHex: seedHex,
      net: 'Testnet',
      identityIndex,
    } as unknown as Parameters<typeof createCredentialPayload>[0],
    expiry,
  );
  const address = getAccountAddress(payload.unsignedCdi.credId).address;
  const signingKey = ConcordiumHdWallet.fromHex(seedHex, 'Testnet')
    .getAccountSigningKey(0, identityIndex, config.cred)
    .toString('hex');
  const signature = await signCredentialTransaction(payload, signingKey);
  // the serialization is what would be sent: a dry run builds it, so a malformed payload fails here and not on chain
  const serialized = serializeCredentialDeploymentPayload([signature], payload);
  if (config.keyOutFile !== undefined) writeSecretFile(config.keyOutFile, `${signingKey}\n`);
  if (config.dryRun === true)
    return { address, cred: config.cred, credentialTransaction: '', faucetSubmission: '' };
  const hash = await node.sendCredentialDeploymentTransaction(serialized, expiry);
  await node.waitForTransactionFinalization(hash, 120_000);
  if (config.faucet === false)
    return { address, cred: config.cred, credentialTransaction: hash.toString(), faucetSubmission: '' };

  const balance = async (): Promise<bigint> =>
    (await node.getAccountInfo(AccountAddress.fromBase58(address))).accountAmount.microCcdAmount;
  const faucet = (await (
    await fetch(`${WALLET_PROXY}/v0/testnetGTUDrop/${address}`, { method: 'PUT' })
  ).json()) as {
    submissionId: string;
  };
  for (let i = 0; i < 60 && (await balance()) === 0n; i++) await sleep(3000);
  if ((await balance()) === 0n) throw new Error('the faucet payment did not arrive in time');
  return {
    address,
    cred: config.cred,
    credentialTransaction: hash.toString(),
    faucetSubmission: faucet.submissionId,
  };
}
