// Read only: the bytes the live schema encoder gives for the parameter of CIS-8004.setMetadata (aa/mandate, value 010203), to
// check the layout the owner sponsor reads. Nothing is signed or sent.
import { GrpcWebChainReader, TESTNET_REGISTRY } from '@allegedly-autonomous/core';

const reader = new GrpcWebChainReader();
const block = await reader.finalizedBlock();
const moduleRef = await reader.moduleRefAt(TESTNET_REGISTRY.agentRegistry, block.hash);
const hex = await reader.encodeParameter({
  moduleRef,
  contractName: 'CIS-8004',
  entrypoint: 'setMetadata',
  blockHash: block.hash,
  json: { token_id: '9806000000000000', key: 'aa/mandate', value: [1, 2, 3] },
});
console.log(hex);
process.exit(0);
