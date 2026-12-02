// Records, from the live Concordium testnet, what the registries say about an EVM key under every namespace a gate
// accepts, as a fixture: a signed (never settled) x402 authorization, the requirements, and every chain read the
// resolution made, at one pinned finalized block. Offline tests replay it.
//
// The authorization is signed by the key in AA_KEY_FILE for the seller in AA_SELLER_PAY_TO and is never sent to a
// facilitator. It is valid for AA_VALID_SECONDS (default 90), so it is already expired when the fixture is committed.
// The key is read inside this script and never printed or copied.
//
// Usage: AA_KEY_FILE=<path> AA_SELLER_PAY_TO=<address> AA_CASE_NAME=<name> AA_CASE_NOTE=<text> \
//   pnpm --filter @allegedly-autonomous/core exec tsx scripts/record-namespaces.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import {
  finalizeReceiptV2,
  readerFromEnv,
  replay,
  resolveV2,
  type Hex,
  type X402Requirements,
} from '../src/index.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const name = env('AA_CASE_NAME');
const account = privateKeyToAccount(readFileSync(env('AA_KEY_FILE'), 'utf8').trim() as Hex);
const validSeconds = Number(process.env['AA_VALID_SECONDS'] ?? '90');

const requirements: X402Requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: USDC,
  amount: '1000',
  payTo: env('AA_SELLER_PAY_TO'),
  maxTimeoutSeconds: 600,
  extra: { name: 'USDC', version: '2' },
};

const nowUnix = Math.floor(Date.now() / 1000);
const nonce = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}` as Hex;
const authorization = {
  from: account.address,
  to: requirements.payTo,
  value: requirements.amount,
  validAfter: '0',
  validBefore: String(nowUnix + validSeconds),
  nonce,
};
const signature = await account.signTypedData({
  domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: USDC },
  types: {
    TransferWithAuthorization: [
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' },
      { name: 'validBefore', type: 'uint256' },
      { name: 'nonce', type: 'bytes32' },
    ],
  },
  primaryType: 'TransferWithAuthorization',
  message: {
    from: authorization.from as Hex,
    to: authorization.to as Hex,
    value: BigInt(authorization.value),
    validAfter: 0n,
    validBefore: BigInt(authorization.validBefore),
    nonce,
  },
});
const paymentPayload = { x402Version: 2, accepted: requirements, payload: { authorization, signature } };

// The reader the environment describes (AA_CONCORDIUM_ENDPOINTS, AA_ALLOW_PLAINTEXT, AA_CROSSCHECK), so a failover or a
// cross-check can be recorded with real nodes. The recording wrapper keeps the nodes the reader reports.
const reader = new RecordingChainReader(readerFromEnv(process.env));
// AA_BLOCK pins an earlier finalized block instead of the latest one, to record a state the chain has since left.
const pinnedHash = process.env['AA_BLOCK'];
const pinned = pinnedHash === undefined || pinnedHash === '' ? undefined : await reader.blockInfo(pinnedHash);
const resolution = await resolveV2({
  paymentPayload,
  requirements,
  reader,
  nowUnix,
  ...(pinned ? { block: pinned } : {}),
});
const body = resolution.body;

// AA_EXTRA_READ=getAgentWallet also reads one reserved entrypoint for the selected agent, at the same block, so a
// vector can carry a real read whose id a verifier of this version does not replay.
const extraReads: unknown[] = [];
if (process.env['AA_EXTRA_READ'] === 'getAgentWallet' && body.decoded?.selected && body.chain) {
  const contract = body.chain.agentRegistry;
  const blockHash = body.chain.block.hash;
  const moduleRef = await reader.moduleRefAt(contract, blockHash);
  const parameterHex = await reader.encodeParameter({
    moduleRef,
    contractName: 'CIS-8004',
    entrypoint: 'getAgentWallet',
    blockHash,
    json: body.decoded.selected.tokenId,
  });
  const returnHex = await reader.invoke({
    contract,
    contractName: 'CIS-8004',
    entrypoint: 'getAgentWallet',
    parameterHex,
    blockHash,
  });
  extraReads.push({
    kind: 'contract',
    id: 'getAgentWallet',
    contract,
    contractName: 'CIS-8004',
    entrypoint: 'getAgentWallet',
    moduleRef,
    parameterHex,
    returnHex,
  });
}

// Replay the receipt through the same recording reader, so the calls replay needs (genesis, block info) are recorded too.
const replayed = await replay(await finalizeReceiptV2(body, {}), { reader, recorderAccountability: false });
const broken = replayed.checks.filter((c) => c.result === 'fail');
if (broken.length > 0) throw new Error(`the receipt did not replay: ${JSON.stringify(broken)}`);

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../test/fixtures/namespaces');
mkdirSync(target, { recursive: true });
writeFileSync(
  join(target, `${name}.json`),
  `${JSON.stringify(
    {
      recorded:
        'RECORDED from the live Concordium testnet by scripts/record-namespaces.ts. Do not edit by hand.',
      name,
      note: process.env['AA_CASE_NOTE'] ?? '',
      expectReason: resolution.verdict.reason,
      expectMatched: body.binding.matched,
      nowUnix,
      requirements,
      paymentPayload,
      policy: body.policy,
      payerAddress: account.address,
      block: body.chain === null ? null : { hash: body.chain.block.hash, height: body.chain.block.height },
      // the exact body this live resolution made, including which nodes served it, so a vector can carry it unchanged
      body,
      extraReads,
      calls: reader.calls,
    },
    null,
    2,
  )}\n`,
);
console.log(
  `${name}: ${resolution.verdict.decision} ${resolution.verdict.reason}, matched ${String(body.binding.matched)}, ${body.reads.length} reads, ${reader.calls.length} recorded calls`,
);
for (const m of body.decoded?.matches ?? [])
  console.log(
    `  ${m.namespace}: key ${m.keyOwner ?? 'none'} ${m.keyStatus ?? ''}, agent ${m.tokenId ?? 'none'} ${m.agentStatus ?? ''}`,
  );
