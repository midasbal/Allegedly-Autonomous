// Read-only: lists the receive entrypoints of the two registry contracts on the Concordium testnet, and prints the
// parameter template of the ones named on the command line, so an operator can see which operations exist (for example
// whether the key registry has an owner-side key revoke). Sends nothing.
//   tsx scripts/inspect-registry.ts [CIS-8.revoke CIS-8004.setExternalReference ...]
import { credentials } from '@grpc/grpc-js';
import {
  ContractAddress,
  ContractName,
  EntrypointName,
  ModuleReference,
  displayTypeSchemaTemplate,
  getUpdateContractParameterSchema,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { TESTNET_REGISTRY } from '@allegedly-autonomous/core';

const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const wanted = process.argv.slice(2);
for (const [name, contract] of [
  ['CIS-8 key registry', TESTNET_REGISTRY.keyRegistry],
  ['CIS-8004 agent registry', TESTNET_REGISTRY.agentRegistry],
] as const) {
  const info = await node.getInstanceInfo(
    ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex)),
  );
  const moduleRef = info.sourceModule.moduleRef;
  console.log(`${name} (${contract.index},${contract.subindex}), module ${moduleRef}`);
  for (const method of [...info.methods].sort()) console.log(`  ${method}`);
  const embedded = await node.getEmbeddedSchema(ModuleReference.fromHexString(moduleRef));
  for (const method of wanted) {
    const [contractName, entrypoint] = method.split('.');
    if (
      contractName === undefined ||
      entrypoint === undefined ||
      !info.methods.some((m) => m.toString() === method)
    )
      continue;
    if (embedded === undefined) continue;
    const parameter = getUpdateContractParameterSchema(
      embedded.buffer,
      ContractName.fromString(contractName),
      EntrypointName.fromString(entrypoint),
    );
    console.log(`  parameter of ${method}: ${displayTypeSchemaTemplate(new Uint8Array(parameter).buffer)}`);
  }
}
