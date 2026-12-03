// Read only: the embedded schema of the CIS-8004 module, and for one entrypoint the parameter type's template. Nothing is sent.
//
//   tsx scripts/schema-peek.ts [entrypoint]
import { credentials } from '@grpc/grpc-js';
import { BlockHash, ModuleReference } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { GrpcWebChainReader, TESTNET_REGISTRY } from '@allegedly-autonomous/core';

const reader = new GrpcWebChainReader();
const block = await reader.finalizedBlock();
const moduleRef = await reader.moduleRefAt(TESTNET_REGISTRY.agentRegistry, block.hash);
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const embedded = await node.getEmbeddedSchema(
  ModuleReference.fromHexString(moduleRef),
  BlockHash.fromHexString(block.hash),
);
if (embedded === undefined) throw new Error('the module embeds no schema');
const schema = new Uint8Array(embedded.buffer);
console.log(`module ${moduleRef}, schema ${schema.length} bytes`);
// the entrypoint names, as the printable strings in the schema that are receive-function names (no spaces, letters only)
const text = Buffer.from(schema).toString('latin1');
const names = new Set(text.match(/[a-z][A-Za-z0-9_]{3,40}/g) ?? []);
console.log(
  [...names]
    .filter((n) =>
      /^(set|get|register|revoke|agent|owner|operator|transfer|is|update|unset|clear|add|remove|upgrade|view|metadata)/.test(
        n,
      ),
    )
    .sort()
    .join(' '),
);
const entry = process.argv[2];
if (entry !== undefined) {
  // the parameter is encoded from JSON against the schema, so ask for the schema's own description of what it expects: give it
  // an empty object and read the error the encoder gives, which names the field it wants
  const extra = process.argv[3] === undefined ? [] : [JSON.parse(process.argv[3]) as unknown];
  for (const json of [{}, ...extra] as const) {
    try {
      const encoded = await reader.encodeParameter({
        moduleRef,
        contractName: 'CIS-8004',
        entrypoint: entry,
        blockHash: block.hash,
        json,
      });
      console.log(`${entry} accepted ${JSON.stringify(json)} -> ${encoded.slice(0, 80)}`);
    } catch (error) {
      const cause = (error as { cause?: unknown }).cause;
      console.log(
        `${entry} with ${JSON.stringify(json)}: ${cause instanceof Error ? cause.message.slice(0, 300) : error instanceof Error ? error.message.slice(0, 200) : 'unknown'}`,
      );
    }
  }
}
process.exit(0);
