// Read only: prints the decoded agent_uri and metadata_hash of one agent, as the SDK decodes the agentOf return, so the
// shape the parser has to handle can be seen. Usage: tsx scripts/peek-agent-shape.ts <testnet|mainnet> <token id number>
import { NETWORK_CONFIGS, readerFromEnv, expectedParameterJson } from '../src/index.js';

const network = process.argv[2] === 'mainnet' ? 'mainnet' : 'testnet';
const tokenNumber = Number(process.argv[3]);
const config = NETWORK_CONFIGS[network];
const reader = readerFromEnv({}, network);
const bytes = new Uint8Array(8);
new DataView(bytes.buffer).setBigUint64(0, BigInt(tokenNumber), true);
const token = Buffer.from(bytes).toString('hex');
const block = await reader.finalizedBlock();
const contract = config.registry.agentRegistry;
const moduleRef = await reader.moduleRefAt(contract, block.hash);
const parameterHex = await reader.encodeParameter({
  moduleRef,
  contractName: 'CIS-8004',
  entrypoint: 'agentOf',
  blockHash: block.hash,
  json: expectedParameterJson('agentOf', { registry: config.registry, token }),
});
const returnHex = await reader.invoke({
  contract,
  contractName: 'CIS-8004',
  entrypoint: 'agentOf',
  parameterHex,
  blockHash: block.hash,
});
const decoded = (await reader.decodeReturn({
  moduleRef,
  contractName: 'CIS-8004',
  entrypoint: 'agentOf',
  blockHash: block.hash,
  returnHex,
})) as {
  Some?: Record<string, unknown>[];
};
const agent = decoded.Some?.[0] ?? {};
console.log('keys', Object.keys(agent));
const show = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? `bigint:${v}` : v));
console.log('agent_uri', show(agent['agent_uri']));
console.log('metadata_hash', show(agent['metadata_hash']));
