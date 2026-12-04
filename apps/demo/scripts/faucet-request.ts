// One EUDemo faucet request for one account, following the faucet dApp's real flow (https://allowlist.testnet.concordium.com/) and
// nothing else:
//
//   1. a presentation that proves the account's credential has a `nationality` in the dApp's 27 EU country codes, with a random
//      32-byte challenge, built headlessly the way the Concordium browser wallet builds it for the dApp's request
//      (statement AttributeInSet nationality, idQualifier cred, issuer 0), from the identity the account's credential belongs to;
//   2. POST it to the web3id verifier (POST /v0/verify), exactly as the dApp does;
//   3. ONLY if the verifier answers OK, POST /token-distribution/distribute {userAccount, tokenId} to the dApp's backend, and poll
//      /token-distribution/status/<processId> until it says completed or failed.
//
// Hard limits, kept in code: distribute is called at most once per account (a ledger file records it, and a second request for
// the same account is refused here), never without a successful verification for that account first, and nothing is tried to
// find out what the backend checks. Without --go it only builds the presentation and checks it locally: no request is made.
//
//   tsx scripts/faucet-request.ts <account address> <identity index> <credential number> [--go]
//
// Environment: AA_CONCORDIUM_SEED_FILE (the wallet seed phrase file), AA_IDENTITY_FILE_0 and AA_IDENTITY_FILE_1 (the identity
// object files), AA_FAUCET_LEDGER (the ledger file; default ./evidence-out/faucet-ledger.json).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { credentials } from '@grpc/grpc-js';
import { mnemonicToSeedSync } from '@scure/bip39';
import {
  AccountAddress,
  ConcordiumHdWallet,
  StatementTypes,
  createAccountCommitmentInputWithHdWallet,
  createAccountDID,
  getVerifiablePresentation,
  verifyPresentation,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { bytesToHex } from '@allegedly-autonomous/core';

const [address, identityArg, credArg, flag] = process.argv.slice(2);
if (!address || identityArg === undefined || credArg === undefined)
  throw new Error('usage: <account address> <identity index> <credential number> [--go]');
const identityIndex = Number(identityArg);
const credNumber = Number(credArg);
const go = flag === '--go';

const VERIFIER = 'https://web3id-verifier.testnet.concordium.com';
const BACKEND = 'https://allowlistapi.testnet.concordium.com';
const TOKEN = 'EUDemo';
const need = (variable: string): string => {
  const value = process.env[variable];
  if (!value) throw new Error(`set ${variable}`);
  return value;
};
const LEDGER = process.env['AA_FAUCET_LEDGER'] ?? './evidence-out/faucet-ledger.json';
const IDENTITY_FILE_VARIABLES: Record<number, string> = { 0: 'AA_IDENTITY_FILE_0', 1: 'AA_IDENTITY_FILE_1' };
// the dApp's own set: the 27 EU member states
const EU = [
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GR',
  'HR',
  'HU',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
];

type Ledger = Record<string, { verifier?: string; distribute?: string; processId?: string; at: string }[]>;
const readLedger = (): Ledger =>
  existsSync(LEDGER) ? (JSON.parse(readFileSync(LEDGER, 'utf8')) as Ledger) : {};
const writeLedger = (ledger: Ledger): void => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
};
const log = (line: string): void => console.log(line);

const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const info = await node.getAccountInfo(AccountAddress.fromBase58(address));
const parameters = await node.getCryptographicParameters();
const globalContext = (parameters as { value?: unknown }).value ?? parameters;

// the wallet and the identity the credential belongs to
const seedHex = bytesToHex(mnemonicToSeedSync(readFileSync(need('AA_CONCORDIUM_SEED_FILE'), 'utf8').trim()));
const wallet = ConcordiumHdWallet.fromHex(seedHex, 'Testnet');
const idFileVariable = IDENTITY_FILE_VARIABLES[identityIndex];
if (idFileVariable === undefined) throw new Error('only identity 0 and 1 are held');
const attributeList = (JSON.parse(readFileSync(need(idFileVariable), 'utf8')) as { attributeList: unknown })
  .attributeList;
const credId = wallet
  .getCredentialId(0, identityIndex, credNumber, {
    onChainCommitmentKey: (parameters as { onChainCommitmentKey: string }).onChainCommitmentKey,
  })
  .toString('hex');
// the credential must be one of this account's: the presentation is for THIS account
const onChainCredIds = Object.values(info.accountCredentials).map(
  (c) => (c.value.contents as { credId?: string }).credId ?? '',
);
if (!onChainCredIds.includes(credId))
  throw new Error('that credential number is not a credential of this account');

const statement = [{ type: StatementTypes.AttributeInSet, attributeTag: 'nationality', set: EU }];
const challenge = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
const request = {
  challenge,
  credentialStatements: [{ statement, id: createAccountDID('Testnet', credId) }],
};
const commitmentInput = createAccountCommitmentInputWithHdWallet(
  statement as never,
  0,
  attributeList as never,
  wallet,
  identityIndex,
  credNumber,
);
const presentation = getVerifiablePresentation({
  request: request as never,
  globalContext: globalContext as never,
  commitmentInputs: [commitmentInput],
});
const body = presentation.toString();
log(
  `presentation built for ${address} (credential ${credId.slice(0, 12)}..., ${body.length} bytes, challenge ${challenge.slice(0, 12)}...)`,
);

// checked locally with the SDK against the account's own public commitments: no request is made
try {
  const credential = Object.values(info.accountCredentials).find(
    (c) => (c.value.contents as { credId?: string }).credId === credId,
  )!;
  const commitments = (
    credential.value.contents as { commitments: { cmmAttributes: Record<string, string> } }
  ).commitments.cmmAttributes;
  verifyPresentation(presentation, globalContext as never, [{ type: 'account', commitments }]);
  log(
    'LOCAL CHECK: the SDK verifies the presentation against the account commitments and the chain parameters',
  );
} catch (error) {
  log(`LOCAL CHECK failed: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown'}`);
  process.exit(1);
}
if (!go) {
  log('DRY RUN: nothing was sent to the verifier or the backend.');
  process.exit(0);
}

const ledger = readLedger();
const history = (ledger[address] ??= []);
if (history.some((h) => h.distribute !== undefined)) {
  log('REFUSED: distribute was already called for this account. Never more than one request per account.');
  process.exit(1);
}

// what the dApp does on connect: read the balance and the allow-list state (read only)
const get = async (path: string): Promise<unknown> => {
  const response = await fetch(`${BACKEND}${path}`);
  return response.ok ? ((await response.json()) as unknown) : `HTTP ${response.status}`;
};
log(
  `before: balance ${JSON.stringify(await get(`/token-distribution/balance/${TOKEN}/${address}`))}, allow list ${JSON.stringify(await get(`/token-distribution/allowlist/${address}/${TOKEN}`))}`,
);

// step 2: the verifier, as the dApp does
const verified = await fetch(`${VERIFIER}/v0/verify`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body,
});
const verifierText = await verified.text();
log(`verifier: HTTP ${verified.status} ${verifierText.slice(0, 300)}`);
history.push({ verifier: `HTTP ${verified.status}`, at: new Date().toISOString() });
writeLedger(ledger);
if (!verified.ok) {
  log('STOP: the verifier did not report success for this account, so distribute is NOT called.');
  process.exit(1);
}

// step 3: distribute, once, only after the verifier's success
history.push({ distribute: 'called', at: new Date().toISOString() });
writeLedger(ledger);
const distributed = await fetch(`${BACKEND}/token-distribution/distribute`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ userAccount: address, tokenId: TOKEN }),
});
const distributedText = await distributed.text();
log(`distribute: HTTP ${distributed.status} ${distributedText.slice(0, 300)}`);
if (!distributed.ok) process.exit(1);
const processId = (JSON.parse(distributedText) as { processId: string }).processId;
history[history.length - 1]!.processId = processId;
writeLedger(ledger);

// polling the process, as the dApp does (every 5 seconds, at most 90 times)
for (let i = 0; i < 90; i++) {
  const status = (await (await fetch(`${BACKEND}/token-distribution/status/${processId}`)).json()) as {
    status: string;
    error?: string;
    result?: unknown;
  };
  if (status.status === 'completed') {
    log(`status: completed ${JSON.stringify(status.result ?? {}).slice(0, 300)}`);
    break;
  }
  if (status.status === 'failed') {
    log(`status: FAILED ${status.error ?? ''}`);
    process.exit(1);
  }
  await new Promise((done) => setTimeout(done, 5000));
}
log(
  `after: balance ${JSON.stringify(await get(`/token-distribution/balance/${TOKEN}/${address}`))}, allow list ${JSON.stringify(await get(`/token-distribution/allowlist/${address}/${TOKEN}`))}`,
);
process.exit(0);
