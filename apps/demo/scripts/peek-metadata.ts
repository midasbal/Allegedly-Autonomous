// Read only: reads one metadata entry of an agent on the testnet at the last finalized block and prints how the SDK decodes
// the return (so the shape the parser has to handle can be seen), without printing more than a short prefix of the value.
//   tsx scripts/peek-metadata.ts <token id, 16 hex> <key>
import { NETWORK_CONFIGS, readerFromEnv } from '@allegedly-autonomous/core';

const [token, key] = process.argv.slice(2);
if (token === undefined || key === undefined) throw new Error('usage: peek-metadata.ts <token id> <key>');
const config = NETWORK_CONFIGS.testnet;
const reader = readerFromEnv({});
const block = await reader.finalizedBlock();
const contract = config.registry.agentRegistry;
const moduleRef = await reader.moduleRefAt(contract, block.hash);
const parameterHex = await reader.encodeParameter({
  moduleRef,
  contractName: 'CIS-8004',
  entrypoint: 'getMetadata',
  blockHash: block.hash,
  json: { token_id: token, key },
});
const returnHex = await reader.invoke({
  contract,
  contractName: 'CIS-8004',
  entrypoint: 'getMetadata',
  parameterHex,
  blockHash: block.hash,
});
const decoded = await reader.decodeReturn({
  moduleRef,
  contractName: 'CIS-8004',
  entrypoint: 'getMetadata',
  blockHash: block.hash,
  returnHex,
});
const show = (value: unknown): string =>
  JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? `bigint:${v}` : v));
console.log('returnHex length', returnHex.length, 'first bytes', returnHex.slice(0, 24));
console.log('decoded (first 160 chars):', show(decoded).slice(0, 160));
console.log(
  'typeof element of the byte list:',
  (() => {
    const some = (decoded as { Some?: unknown[] }).Some;
    const list = some?.[0];
    return Array.isArray(list) ? typeof list[0] : 'not a list';
  })(),
);
process.exit(0);
