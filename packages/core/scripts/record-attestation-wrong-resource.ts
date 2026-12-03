// Stage 3, pass 1, fix A3. Makes ONE presentation, offline (no transaction), whose nonce is the right one for an agent token and
// its owner but whose resource id is another string, and saves it as a public fixture. It is the presentation the resource-id
// check exists to refuse, and the real proof can only be made with the identity's secrets, which no test holds.
//
// It is made for the same agent token, owner, context block and statements as the recorded presentation in
// test/fixtures/attestation/fixture.json, so the chain-level test can run it over the same recorded answers of the node.
//
//   AA_SEED_FILE=... AA_IDENTITY_FILE=... AA_STAGE0_ACCOUNTS=... AA_ACCOUNT_LABEL=D tsx scripts/record-attestation-wrong-resource.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildPresentation,
  presentationSha256,
  statementsFor,
  ymdOfUnix,
  attestationNonce,
} from '../src/index.js';
import { loadAttestationFixture } from '../test/support/attestation-world.js';

const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`set ${name}`);
  return v;
};
const here = dirname(fileURLToPath(import.meta.url));
const fx = loadAttestationFixture();
const accounts = JSON.parse(readFileSync(env('AA_STAGE0_ACCOUNTS'), 'utf8')) as Record<
  string,
  { credId: string; cred: number; identityIndex: number }
>;
const account = accounts[env('AA_ACCOUNT_LABEL')]!;
const identity = JSON.parse(readFileSync(env('AA_IDENTITY_FILE'), 'utf8')) as { attributeList: unknown };
const WRONG = `${fx.tokenAddress}-not-this-agent`;

const presentation = buildPresentation({
  seedPhrase: readFileSync(env('AA_SEED_FILE'), 'utf8'),
  network: 'Testnet',
  attributeList: identity.attributeList,
  identityProvider: 0,
  identityIndex: account.identityIndex,
  credNumber: account.cred,
  credId: fx.credId,
  tokenAddress: fx.tokenAddress,
  ownerAccount: fx.owner,
  contextBlockHash: fx.contextBlock.hash,
  statements: statementsFor(
    fx.requirement,
    ymdOfUnix(Math.floor(Date.parse(fx.contextBlock.slotTime) / 1000)),
  ),
  globalContext: fx.parameters as never,
  resourceIdForTests: WRONG,
});

writeFileSync(
  resolve(here, '../test/fixtures/attestation/wrong-resource.json'),
  `${JSON.stringify({
    note: 'Public data only. Made offline by scripts/record-attestation-wrong-resource.ts: the nonce is the right one for this token and owner, and the resource id is another string. No transaction.',
    token: fx.token,
    tokenAddress: fx.tokenAddress,
    owner: fx.owner,
    nonce: attestationNonce(fx.tokenAddress, fx.owner),
    resourceId: WRONG,
    presentation,
    presentationSha256: presentationSha256(presentation),
  })}\n`,
);
console.log('wrote wrong-resource.json, sha256', presentationSha256(presentation));
