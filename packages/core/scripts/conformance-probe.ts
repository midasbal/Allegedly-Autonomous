// Read only. Five counted requests to the hosted Agent Registry service about ONE known mainnet agent, to see the shape of what the
// hosted owner_of_key, agent_by_external_reference and check-badge answer, before the comparison is written.
//   node --import tsx scripts/conformance-probe.ts <scan.jsonl> <token number> <out file>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { NETWORK_CONFIGS, badgeShort } from '../src/index.js';
import { HostedMcp, MCP_BASE, hostedRequest, requestsMade } from './hosted.js';

const [scanPath, numberArg, out] = process.argv.slice(2);
if (scanPath === undefined || numberArg === undefined || out === undefined)
  throw new Error('give scan, token number, out file');
const line = readFileSync(scanPath, 'utf8')
  .split('\n')
  .filter((l) => l.trim() !== '')
  .map(
    (l) =>
      JSON.parse(l) as {
        n: number;
        token: string;
        ext?: {
          kind?: { Cis8?: { key_type: string; namespace: string; public_key: (string | number)[] }[] };
        };
      },
  )
  .find((l) => l.n === Number(numberArg));
const key = line?.ext?.kind?.Cis8?.[0];
if (line === undefined || key === undefined) throw new Error('that token has no CIS-8 key in the scan');
const hex = Buffer.from(key.public_key.map(Number)).toString('hex');
const config = NETWORK_CONFIGS.mainnet;

const mcp = new HostedMcp();
await mcp.open();
const owner = await mcp.call('owner_of_key', {
  external_key: { namespace: key.namespace, key_type: key.key_type, public_key_hex: hex },
  network: 'mainnet',
});
const agent = await mcp.call('agent_by_external_reference', {
  external_reference: {
    contract_address: { index: Number(config.registry.keyRegistry.index), subindex: 0 },
    kind: 'Cis8',
    key: { namespace: key.namespace, key_type: key.key_type, public_key_hex: hex },
  },
  network: 'mainnet',
});
const badge = badgeShort(config.registry, line.token);
const check = await hostedRequest(
  'check-badge probe',
  `${MCP_BASE}/v1/check-badge/${badge}?network=mainnet`,
  {
    headers: { accept: 'application/json' },
  },
);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `${JSON.stringify({ token: line.token, key: { ...key, public_key: undefined, hex }, owner, agent, checkBadge: { status: check.status, body: check.text.slice(0, 6000) } }, null, 1)}\n`,
);
console.log(`written to ${out}; hosted requests so far: ${requestsMade()}`);
