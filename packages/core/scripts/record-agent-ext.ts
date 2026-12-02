// Read only. Records, from the live Concordium testnet or mainnet, the agentOf reads of real agents that have both an
// agent_uri and a metadata_hash, at one pinned finalized block, together with what the public agent registry indexer
// reports for the same agents. Offline tests then check that parseAgentRecordExt returns the right uri and the right
// 64-hex hash, and that the hash equals the indexer's.
//
// Agents are taken from the indexer list (https://agent-registry-indexer.concordium.com). Nothing is sent but the query
// string; no key is involved.
//
//   tsx scripts/record-agent-ext.ts <testnet|mainnet> <count>
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAINNET_REGISTRY,
  NETWORK_CONFIGS,
  readAgentOfExt,
  readerFromEnv,
  type RegistryAddresses,
} from '../src/index.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const network = process.argv[2] === 'mainnet' ? 'mainnet' : 'testnet';
const count = Number(process.argv[3] ?? '3');
const registry: RegistryAddresses =
  network === 'mainnet' ? MAINNET_REGISTRY : NETWORK_CONFIGS.testnet.registry;

interface IndexerAgent {
  token_id: number;
  owner_account: string;
  agent_uri: string | null;
  metadata_hash_hex: string | null;
  agent_wallet: string | null;
  status: string;
}

const response = await fetch(
  `https://agent-registry-indexer.concordium.com/agents?network=${network}&limit=50`,
  {
    headers: { accept: 'application/json' },
  },
);
if (!response.ok) throw new Error(`the indexer answered ${response.status}`);
const listed = ((await response.json()) as { agents: IndexerAgent[] }).agents;
const candidates = listed.filter(
  (a) =>
    a.status === 'Active' &&
    a.agent_uri !== null &&
    a.metadata_hash_hex !== null &&
    /^[0-9a-f]{64}$/.test(a.metadata_hash_hex),
);
console.log(`${network}: ${listed.length} listed, ${candidates.length} Active with both a uri and a hash`);

/** A token id as the registry writes it: the number as 8 little-endian bytes, in lowercase hex. */
const tokenHex = (n: number): string => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(n), true);
  return Buffer.from(bytes).toString('hex');
};

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../test/fixtures/agent-ext');
mkdirSync(target, { recursive: true });

// A few agents with different uri hosts, so one odd host does not stand for all of them.
const seenHosts = new Set<string>();
let written = 0;
for (const agent of candidates) {
  if (written >= count) break;
  const host = new URL(agent.agent_uri as string).host;
  if (seenHosts.has(host)) continue;
  seenHosts.add(host);
  const reader = new RecordingChainReader(readerFromEnv({}, network));
  const block = await reader.finalizedBlock();
  const token = tokenHex(agent.token_id);
  const { record, read } = await readAgentOfExt(reader, registry, token, block.hash);
  const name = `${network}-agent-${agent.token_id}`;
  writeFileSync(
    join(target, `${name}.json`),
    `${JSON.stringify(
      {
        recorded: `RECORDED read only from the live Concordium ${network} by scripts/record-agent-ext.ts. Do not edit by hand.`,
        name,
        network,
        registry,
        token,
        block: { hash: block.hash, height: block.height },
        indexer: agent,
        read,
        calls: reader.calls,
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `${name}: parsed uri ${record?.agentUri ?? 'null'}, hash ${record?.metadataHash ?? 'null'}; indexer hash ${agent.metadata_hash_hex}; ${record?.metadataHash === agent.metadata_hash_hex ? 'SAME' : 'DIFFERENT'}`,
  );
  written++;
}
if (written < count) throw new Error(`only ${written} agents found`);
