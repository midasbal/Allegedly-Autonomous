// Read only. Scans CIS-8004 agent records of one network at ONE pinned finalized block through the node (not through a hosted
// service), and writes one JSON line per token: its status, owner, card uri and hash, wallet, and its external reference (the key
// the agent stands behind) when it has one. Nothing is sent to a chain.
//   node --import tsx scripts/mainnet-scan.ts <testnet|mainnet> <out file> <from token number> <to token number> [block hash]
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { NETWORK_CONFIGS, readerFromEnv, unwrapOption, type ConfiguredNetworkName } from '../src/index.js';
import { expectedParameterJson } from '../src/registry.js';

const [networkArg, out, fromArg, toArg, blockArg] = process.argv.slice(2);
const network: ConfiguredNetworkName = networkArg === 'mainnet' ? 'mainnet' : 'testnet';
if (out === undefined || fromArg === undefined || toArg === undefined)
  throw new Error('give out file, from and to');
const from = Number(fromArg);
const to = Number(toArg);
const config = NETWORK_CONFIGS[network];
const reader = readerFromEnv(process.env, network);
mkdirSync(dirname(out), { recursive: true });

const block = blockArg ? await reader.blockInfo(blockArg) : await reader.finalizedBlock();
if (!existsSync(`${out}.block`)) writeFileSync(`${out}.block`, JSON.stringify({ network, block }));
const pinned = JSON.parse(readFileSync(`${out}.block`, 'utf8')) as {
  block: { hash: string; height: string };
};
const blockHash = pinned.block.hash;
console.log(`network ${network}, pinned block ${pinned.block.height} ${blockHash.slice(0, 16)}...`);

const moduleRef = await reader.moduleRefAt(config.registry.agentRegistry, blockHash);
const tokenHex = (n: number): string => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(n));
  return bytes.toString('hex');
};
// the contract decodes large numbers as bigint
const stringify = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
const started = Date.now();
let found = 0;
for (let n = from; n < to; n++) {
  const token = tokenHex(n);
  try {
    const parameterHex = await reader.encodeParameter({
      moduleRef,
      contractName: 'CIS-8004',
      entrypoint: 'agentOf',
      blockHash,
      json: expectedParameterJson('agentOf', { registry: config.registry, token }),
    });
    const returnHex = await reader.invoke({
      contract: config.registry.agentRegistry,
      contractName: 'CIS-8004',
      entrypoint: 'agentOf',
      parameterHex,
      blockHash,
    });
    const decoded = (await reader.decodeReturn({
      moduleRef,
      contractName: 'CIS-8004',
      entrypoint: 'agentOf',
      blockHash,
      returnHex,
    })) as unknown;
    const record = unwrapOption(decoded) as Record<string, unknown> | null;
    if (record === null) {
      appendFileSync(out, `${JSON.stringify({ n, token, found: false })}\n`);
      continue;
    }
    const ext = unwrapOption(record['external_reference']) as unknown;
    if (ext !== null) found += 1;
    appendFileSync(
      out,
      `${stringify({
        n,
        token,
        found: true,
        status: record['status'],
        owner: record['owner'],
        uri: unwrapOption(record['agent_uri']),
        hasMetadataHash: unwrapOption(record['metadata_hash']) !== null,
        wallet: unwrapOption(record['agent_wallet']),
        // the key the agent stands behind, as the contract decodes it (kept as it is: its shape is read from the output)
        ext,
      })}\n`,
    );
  } catch (error) {
    appendFileSync(
      out,
      `${JSON.stringify({ n, token, error: error instanceof Error ? error.message.slice(0, 120) : 'error' })}\n`,
    );
  }
  if ((n - from + 1) % 100 === 0)
    console.log(
      `${n - from + 1} tokens, ${found} with an external reference, ${Math.round((Date.now() - started) / 1000)} s`,
    );
}
console.log(
  `done: ${to - from} tokens, ${found} with an external reference, ${Math.round((Date.now() - started) / 1000)} s`,
);
