// Read-only: prints, for each given endpoint, the genesis hash and, for each given contract index, the module reference
// the instance runs now and the contract name its entrypoints carry. Used to fill and to review the trusted module set.
//
//   tsx scripts/module-refs.ts <host:port> <index> [<index> ...]
import { credentials } from '@grpc/grpc-js';
import { ContractAddress } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';

const [target, ...indexes] = process.argv.slice(2);
if (target === undefined || indexes.length === 0)
  throw new Error('usage: module-refs.ts <host:port> <index> ...');
const [host, port] = target.split(':');
if (host === undefined || port === undefined) throw new Error('the endpoint must be host:port');
const node = new ConcordiumGRPCNodeClient(host, Number(port), credentials.createSsl());
const status = await node.getConsensusStatus();
console.log(`endpoint ${target}, genesis ${status.genesisBlock.toString()}`);
for (const index of indexes) {
  const info = await node.getInstanceInfo(ContractAddress.create(BigInt(index), 0n));
  const names = new Set([...info.methods].map((m) => m.toString().split('.')[0]));
  console.log(
    `  ${index},0 ${[...names].join('/')} module ${info.sourceModule.moduleRef} (${info.methods.length} entrypoints)`,
  );
}
process.exit(0);
