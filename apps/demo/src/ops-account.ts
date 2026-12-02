// Creates a throwaway Concordium testnet account under the operator's wallet seed, and funds it from the testnet
// faucet. For live tests and demos only: it needs the seed and the identity object, so it is operator code, like ops.ts.
// Nothing here prints or returns a key, a seed or a passcode.
import { readFileSync } from 'node:fs';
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
}): Promise<ThrowawayAccount> {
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
      identityIndex: 0,
    } as unknown as Parameters<typeof createCredentialPayload>[0],
    expiry,
  );
  const address = getAccountAddress(payload.unsignedCdi.credId).address;
  const signingKey = ConcordiumHdWallet.fromHex(seedHex, 'Testnet')
    .getAccountSigningKey(0, 0, config.cred)
    .toString('hex');
  const signature = await signCredentialTransaction(payload, signingKey);
  const hash = await node.sendCredentialDeploymentTransaction(
    serializeCredentialDeploymentPayload([signature], payload),
    expiry,
  );
  await node.waitForTransactionFinalization(hash, 120_000);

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
