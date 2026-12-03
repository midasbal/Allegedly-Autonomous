// Records the fixture the attestation tests run on: ONE real presentation and the public chain data it is checked against.
//
// What is recorded is public: the presentation (a zero-knowledge proof and the statements it covers, no attribute values), the
// account's credential record as the node reports it (commitments, not values), the cryptographic parameters, and two block
// infos. The identity object and the seed are read to MAKE the presentation and are never written anywhere.
//
// The presentation is bound to the owner and the agent token of the recorded demo case `payer-migrated-now` (owner 4AT18...,
// token 6b06...), so the resolver tests can run it over those recorded registry reads. The credential really belongs to
// another account (the throwaway account D), so the recorded account address is replaced by the owner's: the proof does not
// look at the account address (only the node's answer to "whose credential is this" does, and the tests supply that answer).
//
//   AA_SEED_FILE=~/aa-secrets/concordium-m0-seed AA_IDENTITY_FILE=~/aa-secrets/stage0/identity1.json \
//   AA_STAGE0_ACCOUNTS=~/aa-secrets/stage0/accounts.json AA_ACCOUNT_LABEL=D tsx scripts/record-attestation-fixture.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlockHash, ConcordiumGRPCWebClient } from '@concordium/web-sdk';
import {
  GrpcWebChainReader,
  TESTNET_REGISTRY,
  buildPresentation,
  presentationSha256,
  statementsFor,
  ymdOfUnix,
  type AttestationRequirement,
} from '../src/index.js';
import { badgeShort } from '../src/token-address.js';
import { loadNamespaceCase } from '../test/support/fixtures.js';

const here = dirname(fileURLToPath(import.meta.url));
const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`set ${name}`);
  return v;
};

const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const TOKEN = '6b06000000000000';
const requirement: AttestationRequirement = {
  maxAgeSeconds: 7200,
  statements: [
    { type: 'minAge', years: 18 },
    { type: 'idNotExpired' },
    { type: 'countryIn', countries: ['DE', 'DK', 'FR'] },
  ],
};

const recordedCase = loadNamespaceCase('payer-migrated-now');
const pinned = (recordedCase.body as { chain: { block: { hash: string; height: string; slotTime: string } } })
  .chain.block;
const reader = new GrpcWebChainReader();
const sdk = new ConcordiumGRPCWebClient('https://grpc.testnet.concordium.com', 20000);

// the context block: a real finalized block about 30 minutes before the pinned block of the recorded case
const wanted = BigInt(pinned.height) - 1200n;
const [contextHash] = await sdk.getBlocksAtHeight(wanted);
if (contextHash === undefined) throw new Error('no block at that height');
const context = await reader.blockInfo(contextHash.toString());
const tip = await reader.finalizedBlock();

const accounts = JSON.parse(readFileSync(env('AA_STAGE0_ACCOUNTS'), 'utf8')) as Record<
  string,
  { address: string; credId: string; cred: number; identityIndex: number }
>;
const account = accounts[env('AA_ACCOUNT_LABEL')]!;
const identity = JSON.parse(readFileSync(env('AA_IDENTITY_FILE'), 'utf8')) as { attributeList: unknown };
const parameters = await reader.cryptographicParameters(tip.hash);
const record = await reader.accountByCredId(account.credId, tip.hash);
if (record === null) throw new Error('the node does not know the credential');

const tokenAddress = badgeShort(TESTNET_REGISTRY, TOKEN);
const presentation = buildPresentation({
  seedPhrase: readFileSync(env('AA_SEED_FILE'), 'utf8'),
  network: 'Testnet',
  attributeList: identity.attributeList,
  identityProvider: 0,
  identityIndex: account.identityIndex,
  credNumber: account.cred,
  credId: account.credId,
  tokenAddress,
  ownerAccount: OWNER,
  contextBlockHash: context.hash,
  statements: statementsFor(requirement, ymdOfUnix(Math.floor(Date.parse(context.slotTime) / 1000))),
  globalContext: parameters as never,
});

const out = {
  note: 'Public data only. Recorded by scripts/record-attestation-fixture.ts. The credential belongs to a throwaway testnet account; the account address below is replaced by the demo owner of the recorded case.',
  token: TOKEN,
  tokenAddress,
  owner: OWNER,
  requirement,
  pinned: { hash: pinned.hash, height: pinned.height, slotTime: pinned.slotTime, finalized: true },
  contextBlock: {
    hash: context.hash,
    height: context.height,
    slotTime: context.slotTime,
    finalized: context.finalized,
  },
  credId: account.credId,
  account: { ...record, accountAddress: OWNER },
  parameters,
  presentation,
  presentationSha256: presentationSha256(presentation),
};
const file = resolve(here, '../test/fixtures/attestation/fixture.json');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `${JSON.stringify(out)}\n`);
console.log(
  'wrote',
  file,
  'context block',
  BlockHash.fromHexString(context.hash).toString().slice(0, 12),
  'sha256',
  out.presentationSha256,
);
