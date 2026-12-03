// Read only: calls CIS-8.view at the last finalized block and prints the shape of what it returns (keys and sizes, with long
// lists cut), so a later script knows which field counts the registered keys.
//
//   tsx scripts/peek-view.ts
import { NETWORK_CONFIGS, readerFromEnv } from '@allegedly-autonomous/core';

const reader = readerFromEnv({});
const registry = NETWORK_CONFIGS.testnet.registry.keyRegistry;
const block = await reader.finalizedBlock();
const moduleRef = await reader.moduleRefAt(registry, block.hash);
const returnHex = await reader.invoke({
  contract: registry,
  contractName: 'CIS-8',
  entrypoint: 'view',
  parameterHex: '',
  blockHash: block.hash,
});
const decoded = await reader.decodeReturn({
  moduleRef,
  contractName: 'CIS-8',
  entrypoint: 'view',
  blockHash: block.hash,
  returnHex,
});
const shape = (value: unknown, depth = 0): unknown => {
  if (Array.isArray(value))
    return `array(${value.length})${value.length > 0 && depth < 2 ? ` of ${JSON.stringify(shape(value[0], depth + 1))}` : ''}`;
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, depth < 3 ? shape(v, depth + 1) : '...']),
    );
  return typeof value === 'bigint' ? value.toString() : value;
};
console.log(`block ${block.height}`);
console.log(JSON.stringify(shape(decoded), null, 2).slice(0, 2500));
process.exit(0);
