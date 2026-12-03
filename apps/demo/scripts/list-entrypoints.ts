// Read only: prints the entrypoints each registry contract exposes at the last finalized block (from the instance info).
//
//   tsx scripts/list-entrypoints.ts
import { credentials } from '@grpc/grpc-js';
import { ContractAddress } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { NETWORK_CONFIGS } from '@allegedly-autonomous/core';

const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const registry = NETWORK_CONFIGS.testnet.registry;
for (const [name, contract] of [
  ['CIS-8 key registry', registry.keyRegistry],
  ['CIS-8004 agent registry', registry.agentRegistry],
] as const) {
  const info = await node.getInstanceInfo(
    ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex)),
  );
  console.log(
    `${name} ${contract.index},${contract.subindex}: ${info.methods.map((m) => m.value).join(' ')}`,
  );
}
process.exit(0);
