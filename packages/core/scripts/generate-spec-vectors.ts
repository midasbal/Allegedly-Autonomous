// Generates spec/vectors/receipt-v1.vectors.json from hand-written synthetic bodies.
// Usage: AA_VECTOR_KEY_FILE=<path to a throwaway key file> pnpm --filter @allegedly-autonomous/core exec tsx scripts/generate-spec-vectors.ts
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import { bytesToHex } from '../src/bytes.js';
import { canonicalBytes, canonicalHash, canonicalJson } from '../src/canonical-json.js';

const keyFile = process.env['AA_VECTOR_KEY_FILE'];
if (!keyFile) throw new Error('set AA_VECTOR_KEY_FILE to the path of a throwaway recorder key file');
const recorder = privateKeyToAccount(readFileSync(keyFile, 'utf8').trim() as `0x${string}`);

const OWNER = '3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV';
const THIEF = '3aazMFk2EmNPwzjhPtwKB4vzdAPCD1ygFYpaetn7RQB1z8ohFs';
const PAYER = '0x999cC0E436d368FA77126eb5c956996FF060eDC0';
const PAY_TO = '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const KEY = '02494e89fb5d657547802bc9b1a994e47a05132d4c3bdb4b703484ac0d191571b9';
const KEY_REG_MODULE = '3236c12fade1b559935906df2e0e43a372234eac5d40599d6e6cb12cdd6b9afd';
const AGENT_REG_MODULE = '0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb';
const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const NONCE = '0x' + 'ab'.repeat(32);

const requirements = (domain: { name: string; version: string } | null = { name: 'USDC', version: '2' }) => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: USDC,
  amount: '10000',
  payTo: PAY_TO,
  assetTransferMethod: 'eip3009',
  domain,
});
const authorization = {
  from: PAYER,
  to: PAY_TO,
  value: '10000',
  validAfter: '0',
  validBefore: '1795356703',
  nonce: NONCE,
};
const chain = {
  network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
  genesisHash: GENESIS,
  block: { hash: 'c0'.repeat(32), height: '51548749', slotTime: '2026-12-01T20:12:25.809Z' },
  keyRegistry: { index: '12801', subindex: '0' },
  agentRegistry: { index: '12802', subindex: '0' },
};
const reads = [
  {
    id: 'ownerOfKey',
    contract: { index: '12801', subindex: '0' },
    contractName: 'CIS-8',
    entrypoint: 'ownerOfKey',
    moduleRef: KEY_REG_MODULE,
    parameterHex: '06000000656970313535',
    returnHex: '01',
  },
  {
    id: 'agentByExternalReference',
    contract: { index: '12802', subindex: '0' },
    contractName: 'CIS-8004',
    entrypoint: 'agentByExternalReference',
    moduleRef: AGENT_REG_MODULE,
    parameterHex: '0132000000000000',
    returnHex: '01',
  },
];
const policy = { id: 'default', version: '1', allowedNetworks: ['eip155:84532'] };

const acceptBody = {
  type: 'allegedly-autonomous/receipt',
  kind: 'resolution',
  notice: 'Resolution receipt. Not proof of payment.',
  observedAtUnix: '1795356000',
  payment: {
    requirements: requirements(),
    payloadKind: 'eip3009',
    accepted: { network: 'eip155:84532', asset: USDC, payTo: PAY_TO, amount: '10000' },
    authorization,
    signature: '0x' + '11'.repeat(65),
    eip712: { chainId: '84532', digest: '0x' + '22'.repeat(32) },
  },
  recovered: { publicKey: KEY, address: PAYER },
  chain,
  binding: { namespace: 'eip155', keyType: 'secp256k1-compressed' },
  reads,
  decoded: {
    keyOwner: OWNER,
    keyStatus: 'Active',
    agentOwner: OWNER,
    agentStatus: 'Active',
    tokenId: '4106000000000000',
    agentWallet: OWNER,
  },
  policy,
  policyHash: canonicalHash(policy),
  pin: { result: 'none' },
  verdict: { decision: 'accept', reason: 'accountable' },
};

const pinnedPolicy = { ...policy, pin: { expectedOwner: OWNER, expectedToken: '4106000000000000' } };
const pinMismatchBody = {
  ...acceptBody,
  decoded: {
    keyOwner: THIEF,
    keyStatus: 'Active',
    agentOwner: THIEF,
    agentStatus: 'Active',
    tokenId: '5206000000000000',
    agentWallet: THIEF,
  },
  policy: pinnedPolicy,
  policyHash: canonicalHash(pinnedPolicy),
  pin: { result: 'fail', field: 'owner', expected: OWNER, got: THIEF },
  verdict: {
    decision: 'refuse',
    reason: 'pin_mismatch',
    detail: { field: 'owner', expected: OWNER, got: THIEF },
  },
  context: { token: '4106000000000000', classification: 'revoked' },
  recorder: { address: recorder.address },
};

const precheckBody = {
  type: 'allegedly-autonomous/receipt',
  kind: 'resolution',
  notice: 'Resolution receipt. Not proof of payment.',
  observedAtUnix: '1795356900',
  payment: {
    requirements: requirements(),
    payloadKind: 'eip3009',
    accepted: null,
    authorization: { ...authorization, validBefore: '1795356800' },
    signature: '0x' + '11'.repeat(65),
    eip712: null,
  },
  recovered: null,
  chain: null,
  binding: { namespace: 'eip155', keyType: 'secp256k1-compressed' },
  reads: [],
  decoded: null,
  policy,
  policyHash: canonicalHash(policy),
  pin: { result: 'none' },
  verdict: { decision: 'refuse', reason: 'precheck_failed', detail: 'expired' },
};

const escapePolicy = {
  id: 'pólica "café" \\ line\nbreak\ttab  ',
  version: '1',
  allowedNetworks: ['eip155:84532'],
};
const escapeBody = {
  ...precheckBody,
  policy: escapePolicy,
  policyHash: canonicalHash(escapePolicy),
};

// A settle-phase receipt: the seller re-checked the verified payment just before settling it.
const settleBody = {
  ...acceptBody,
  observedAtUnix: '1795356004',
  settle: { mode: 'reused', verifyReceiptId: canonicalHash(acceptBody) },
};

// A throttled payment: the signer was recovered, then the seller refused before any chain read.
const rateLimitedBody = {
  ...acceptBody,
  chain: null,
  reads: [],
  decoded: null,
  verdict: { decision: 'refuse', reason: 'rate_limited', detail: 'payer' },
};

const bodies: [string, unknown][] = [
  ['accept-with-chain-reads', acceptBody],
  ['refuse-pin-mismatch-with-context-and-recorder', pinMismatchBody],
  ['refuse-precheck-before-any-chain-read', precheckBody],
  ['string-escaping-and-property-order', escapeBody],
  ['accept-settle-phase-reused', settleBody],
  ['refuse-rate-limited-before-any-chain-read', rateLimitedBody],
];

const vectors = bodies.map(([name, body]) => ({
  name,
  body,
  canonicalJson: canonicalJson(body),
  canonicalUtf8Hex: bytesToHex(canonicalBytes(body)),
  id: canonicalHash(body),
}));

const recorderVectorSource = vectors.find((v) => v.name === 'refuse-pin-mismatch-with-context-and-recorder')!;
const message = `allegedly-autonomous/receipt/v1:${recorderVectorSource.id}`;
const signature = await recorder.signMessage({ message });

const out = {
  description:
    'Test vectors for receipt v1. For each vector, canonicalJson is the RFC 8785 canonical form of body, canonicalUtf8Hex is its UTF-8 encoding, and id is the lowercase hex SHA-256 of those bytes. All values are synthetic.',
  idAlgorithm: 'lowercase hex of SHA-256 over the RFC 8785 canonical UTF-8 bytes of body',
  recorderMessagePrefix: 'allegedly-autonomous/receipt/v1:',
  vectors,
  recorderVector: {
    vector: recorderVectorSource.name,
    message,
    scheme: 'EIP-191 personal_sign over the UTF-8 message',
    address: recorder.address,
    signature,
  },
};

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../../../spec/vectors/receipt-v1.vectors.json');
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, JSON.stringify(out, null, 2) + '\n');
console.log(`wrote ${target} with ${vectors.length} vectors`);
