// Settles one threat-model inference with dry runs only: can a second account register an EVM key that is already Active
// under the same namespace for another account? The node executes each call as the named invoker and nothing is signed or
// sent, so no transaction is made.
//
// It uses the Stage 0 throwaways: key K is Active under the bare eip155 for account A and under eip155:84532 for account B.
// K signs a fresh binding proof for account C, and the node is asked what happens if C submits it. Controls: the same proof
// submitted by an account it does not name must be rejected, and a proof for a namespace where K is bound by nobody must be
// accepted, so that an accepted or rejected answer means something.
//
//   tsx scripts/dry-run-displacement.ts
// Environment: AA_K_KEY_FILE (the key file of K), AA_ACCOUNT_A, AA_ACCOUNT_B, AA_ACCOUNT_C (public addresses).
import { readFileSync } from 'node:fs';
import { credentials } from '@grpc/grpc-js';
import { AccountAddress, BlockHash, ContractAddress, Parameter, ReceiveName } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { privateKeyToAccount } from 'viem/accounts';
import {
  NETWORK_CONFIGS,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
  readOwnerOfKey,
  readerFromEnv,
  type Hex,
} from '@allegedly-autonomous/core';
import { canonicalBindingMessage, registerExternalKeyParameter } from '@allegedly-autonomous/binding';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const network = NETWORK_CONFIGS.testnet;
const k = privateKeyToAccount(readFileSync(env('AA_K_KEY_FILE'), 'utf8').trim() as Hex);
const A = env('AA_ACCOUNT_A');
const B = env('AA_ACCOUNT_B');
const C = env('AA_ACCOUNT_C');
const publicKey = hexToBytes(k.publicKey);
const compressed = bytesToHex(compressPublicKey(publicKey));

const reader = readerFromEnv({});
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const block = await reader.finalizedBlock();
console.log(`finalized block ${block.height} (${block.hash.slice(0, 12)}...), key K address ${k.address}`);

/** What the registry holds for K under a namespace, so each answer below can be read against the state. */
async function holds(namespace: string): Promise<string> {
  const { record } = await readOwnerOfKey(reader, network.registry, compressed, block.hash, namespace);
  if (record === null) return 'nobody';
  const who = record.owner === A ? 'A' : record.owner === B ? 'B' : record.owner === C ? 'C' : record.owner;
  return `${who} (${record.status})`;
}

/** K signs a proof for `account` under `namespace`; `invoker` submits it. The node runs the call and says what it would do. */
async function dryRun(label: string, account: string, namespace: string, invoker: string): Promise<void> {
  const request = {
    account,
    keyRegistry: network.registry.keyRegistry,
    genesisHash: network.genesisHash,
    publicKey,
    namespace,
  };
  const signature = hexToBytes(await k.signMessage({ message: { raw: canonicalBindingMessage(request) } }));
  const json = registerExternalKeyParameter(request, signature);
  const moduleRef = await reader.moduleRefAt(network.registry.keyRegistry, block.hash);
  const parameterHex = await reader.encodeParameter({
    moduleRef,
    contractName: 'CIS-8',
    entrypoint: 'registerExternalKey',
    blockHash: block.hash,
    json,
  });
  const result = await node.invokeContract(
    {
      contract: ContractAddress.create(
        BigInt(network.registry.keyRegistry.index),
        BigInt(network.registry.keyRegistry.subindex),
      ),
      method: ReceiveName.fromString('CIS-8.registerExternalKey'),
      parameter: Parameter.fromHexString(parameterHex),
      invoker: AccountAddress.fromBase58(invoker),
    },
    BlockHash.fromHexString(block.hash),
  );
  const outcome =
    result.tag === 'success'
      ? 'ACCEPTED (the node would execute it)'
      : `REJECTED ${JSON.stringify(result.reason, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}`;
  console.log(`${label}\n    ${outcome}`);
}

console.log('\nstate before: K under eip155 is held by', await holds('eip155'));
console.log('state before: K under eip155:84532 is held by', await holds('eip155:84532'));
console.log('state before: K under eip155:999999 is held by', await holds('eip155:999999'));
console.log('');

// the question
await dryRun(
  'Q1. C submits a fresh proof K signed for C, under the bare eip155 (Active for A):',
  C,
  'eip155',
  C,
);
await dryRun(
  'Q2. C submits a fresh proof K signed for C, under eip155:84532 (Active for B):',
  C,
  'eip155:84532',
  C,
);
// controls
await dryRun(
  'Control 1. B submits a proof K signed for A, under the bare eip155 (must be rejected: the account is not the submitter):',
  A,
  'eip155',
  B,
);
await dryRun(
  'Control 2. C submits a fresh proof K signed for C, under eip155:999999 (K bound by nobody there: must be accepted):',
  C,
  'eip155:999999',
  C,
);
await dryRun(
  'Control 3. A submits a fresh proof K signed for A under the bare eip155, the binding A already holds:',
  A,
  'eip155',
  A,
);

console.log('\nstate after (a dry run changes nothing): K under eip155 is held by', await holds('eip155'));
console.log('state after: K under eip155:84532 is held by', await holds('eip155:84532'));
process.exit(0);
