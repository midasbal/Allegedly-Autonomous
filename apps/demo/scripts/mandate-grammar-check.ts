// Dry runs only, no transaction: does the registry's metadata accept every character the mandate grammar uses, how many
// payees fit in the 486-byte key plus value limit, and does it accept an empty value (which would clear a mandate)?
// The node runs each setMetadata as the agent's owner account and says whether it would execute. Nothing is signed or sent.
//
//   tsx scripts/mandate-grammar-check.ts
// Environment: AA_OWNER_ACCOUNT (the owner's public address), AA_TOKEN (the agent token id, 16 hex characters).
import { credentials } from '@grpc/grpc-js';
import { AccountAddress, BlockHash, ContractAddress, Parameter, ReceiveName } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { NETWORK_CONFIGS, readerFromEnv } from '@allegedly-autonomous/core';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const owner = env('AA_OWNER_ACCOUNT');
const token = env('AA_TOKEN');
const KEY = 'aa/mandate';
const network = NETWORK_CONFIGS.testnet;
const reader = readerFromEnv({});
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const block = await reader.finalizedBlock();
const contract = network.registry.agentRegistry;
const moduleRef = await reader.moduleRefAt(contract, block.hash);

/** What the node says setMetadata(token, key, value) would do when the owner sends it. */
async function dry(key: string, value: Uint8Array): Promise<string> {
  const parameterHex = await reader.encodeParameter({
    moduleRef,
    contractName: 'CIS-8004',
    entrypoint: 'setMetadata',
    blockHash: block.hash,
    json: { token_id: token, key, value: [...value] },
  });
  const result = await node.invokeContract(
    {
      contract: ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex)),
      method: ReceiveName.fromString('CIS-8004.setMetadata'),
      parameter: Parameter.fromHexString(parameterHex),
      invoker: AccountAddress.fromBase58(owner),
    },
    BlockHash.fromHexString(block.hash),
  );
  return result.tag === 'success'
    ? 'accepted'
    : `rejected ${(result.reason as { rejectReason?: number }).rejectReason ?? '?'}`;
}
const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

console.log(
  `block ${block.height}; owner ${owner.slice(0, 8)}..., token ${token}, key "${KEY}" (${KEY.length} bytes)`,
);
console.log(`the limit is 486 bytes for key plus value, so a value may hold ${486 - KEY.length} bytes\n`);

// 1. the key itself, which has a slash
console.log('key "aa/mandate" with the value "v":', await dry(KEY, ascii('v')));

// 2. every character the grammar can write, one at a time, as the whole value
const grammar = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789=;:|';
const verdicts = new Map<string, string[]>();
for (const ch of grammar) {
  const v = await dry(KEY, ascii(ch));
  verdicts.set(v, [...(verdicts.get(v) ?? []), ch]);
}
console.log('\nevery character of the grammar, as a one-byte value:');
for (const [v, chars] of verdicts)
  console.log(`  ${v}: ${chars.length} characters ${v === 'accepted' ? '(all of them)' : chars.join(' ')}`);
// the characters the registry is known to refuse, as negative controls
const refused = new Map<string, string[]>();
for (const ch of ['"', '&', "'", '<', '>', '`', ' ']) {
  const v = await dry(KEY, ascii(ch));
  refused.set(v, [...(refused.get(v) ?? []), ch === ' ' ? '<space>' : ch]);
}
console.log('negative controls (a quote, an ampersand, an apostrophe, angle brackets, a backtick, a space):');
for (const [v, chars] of refused) console.log(`  ${v}: ${chars.join(' ')}`);

// 3. a whole realistic value
const owner50 = owner;
const addr = (n: number): string => `0x${n.toString(16).padStart(40, '0')}`;
const full = (payees: number): string =>
  `v=1;owner=${owner50};net=eip155:84532;asset=0x036CbD53842c5426634e7929541eC2318f3dCF7e;max=2000;payees=${Array.from({ length: payees }, (_v, i) => addr(i + 1)).join('|')};exp=1796999999`;
const minimal = (payees: number): string =>
  `v=1;owner=${owner50};net=eip155:84532;payees=${Array.from({ length: payees }, (_v, i) => addr(i + 1)).join('|')};exp=1796999999`;
console.log('\na full value with one payee:', full(1).length, 'bytes:', await dry(KEY, ascii(full(1))));

// 4. the most payees that fit, for the full form and for the form with only owner, net, payees and exp
for (const [name, build] of [
  ['full (asset, max and payees)', full],
  ['minimal (payees only)', minimal],
] as const) {
  let fits = 0;
  for (let n = 1; n <= 12; n++) {
    const value = build(n);
    const answer = await dry(KEY, ascii(value));
    if (answer === 'accepted') fits = n;
    else {
      console.log(
        `${name}: ${n} payees is ${value.length} bytes: ${answer}; ${fits} payees is the most that fits (${build(fits).length} bytes)`,
      );
      break;
    }
  }
}

// 5. the exact edge: a value of exactly 476 bytes, and one of 477
const pad = (length: number): Uint8Array => ascii('v=1;'.padEnd(length, 'a'));
console.log(
  '\nedge: a 476-byte value:',
  await dry(KEY, pad(476)),
  '; a 477-byte value:',
  await dry(KEY, pad(477)),
);

// 6. an empty value, which is how a mandate would be cleared if the registry has no way to remove an entry
console.log('\nan empty value:', await dry(KEY, new Uint8Array(0)));
process.exit(0);
