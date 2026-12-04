// Read only. Compares OUR resolver with Concordium's hosted tools on a sample of real keys and agents, on both networks:
//   - our ownerOfKey / agentByExternalReference reads against the hosted owner_of_key / agent_by_external_reference;
//   - our card check against the hosted check-badge.
// Hosted requests go through hosted.ts: at most one per second and at most MAX_REQUESTS in all (counted in a file). This script
// stops itself well before the limit. The comparison is evidence, not a fixture: it depends on the hosted service.
//
//   node --import tsx scripts/conformance.ts <out.json> <samples.json>... -- <mainnet badge tokens, comma separated> <testnet badge tokens>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  NETWORK_CONFIGS,
  badgeShort,
  bytesToHex,
  checkAgentCard,
  compressPublicKey,
  hexToBytes,
  readAgentByExternalReferenceExt,
  readOwnerOfKey,
  readerFromEnv,
  type ConfiguredNetworkName,
} from '../src/index.js';
import { createCardFetcher } from '../src/node.js';
import { HostedMcp, MAX_REQUESTS, MCP_BASE, hostedRequest, requestsMade } from './hosted.js';
import type { Sample } from './conformance-sample.js';

const STOP_AT = MAX_REQUESTS - 8;
const args = process.argv.slice(2);
const split = args.indexOf('--');
const [out, ...samplePaths] = args.slice(0, split);
const [mainnetBadges = '', testnetBadges = ''] = args.slice(split + 1);
if (out === undefined || samplePaths.length === 0) throw new Error('give an output file and sample files');

const samples = samplePaths.flatMap((p) => JSON.parse(readFileSync(p, 'utf8')) as Sample[]);
const readers = new Map<ConfiguredNetworkName, ReturnType<typeof readerFromEnv>>();
const readerOf = (n: ConfiguredNetworkName) => {
  let r = readers.get(n);
  if (r === undefined) readers.set(n, (r = readerFromEnv(process.env, n)));
  return r;
};
const tokenNumber = (hex: string): string => {
  const bytes = hexToBytes(`0x${hex}`);
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]!);
  return n.toString();
};

interface Ours {
  supported: boolean;
  note?: string;
  block?: string;
  owner?: { owner: string; status: string } | null;
  agent?: { token: string; owner: string; status: string } | null;
}
async function oursFor(s: Sample): Promise<Ours> {
  if (!/^secp256k1-(compressed|uncompressed)$/.test(s.keyType))
    return { supported: false, note: `key type ${s.keyType}: this resolver looks up secp256k1 keys only` };
  const bytes = hexToBytes(`0x${s.keyHex}`);
  const compressed = bytes.length === 33 ? s.keyHex : bytesToHex(compressPublicKey(bytes));
  const config = NETWORK_CONFIGS[s.network];
  const reader = readerOf(s.network);
  const block = await reader.finalizedBlock();
  const [owner, agent] = await Promise.all([
    readOwnerOfKey(reader, config.registry, compressed, block.hash, s.namespace),
    readAgentByExternalReferenceExt(reader, config.registry, compressed, block.hash, s.namespace),
  ]);
  return {
    supported: true,
    block: block.height,
    owner: owner.record === null ? null : { owner: owner.record.owner, status: owner.record.status },
    agent:
      agent.record === null
        ? null
        : {
            token: tokenNumber(agent.record.tokenId),
            owner: agent.record.owner,
            status: agent.record.status,
          },
  };
}

type Json = Record<string, any> | null;
const hostedOwner = (v: Json): { owner: string; status: string } | null =>
  v === null || typeof v !== 'object' || v['owner'] === undefined
    ? null
    : { owner: String(v['owner']), status: String(v['status']) };
const hostedAgent = (v: Json): { token: string; owner: string; status: string } | null =>
  v === null || typeof v !== 'object' || v['token_id'] === undefined
    ? null
    : { token: String(v['token_id']), owner: String(v['owner_account']), status: String(v['status']) };
const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const mcp = new HostedMcp();
await mcp.open();
const keyResults: Record<string, unknown>[] = [];
for (const s of samples) {
  if (requestsMade() >= STOP_AT) {
    console.log(`stopping before the hosted request limit (${requestsMade()} made)`);
    break;
  }
  const before = await oursFor(s);
  const ownerAnswer = await mcp.call('owner_of_key', {
    external_key: { namespace: s.namespace, key_type: s.keyType, public_key_hex: s.keyHex },
    network: s.network,
  });
  const hOwner = ownerAnswer.ok ? hostedOwner(ownerAnswer.value as Json) : null;
  let agentAnswer: { ok: boolean; value: unknown } | null = null;
  if (hOwner !== null || before.owner != null || before.agent != null) {
    agentAnswer = await mcp.call('agent_by_external_reference', {
      external_reference: {
        contract_address: {
          index: Number(NETWORK_CONFIGS[s.network].registry.keyRegistry.index),
          subindex: 0,
        },
        kind: 'Cis8',
        key: { namespace: s.namespace, key_type: s.keyType, public_key_hex: s.keyHex },
      },
      network: s.network,
    });
  }
  const hAgent = agentAnswer?.ok ? hostedAgent(agentAnswer.value as Json) : null;
  const after = await oursFor(s);
  const agreeOwner = !before.supported ? null : eq(before.owner, hOwner);
  const agreeAgent = !before.supported ? null : eq(before.agent, hAgent);
  const drift = before.supported && (!eq(before.owner, after.owner) || !eq(before.agent, after.agent));
  keyResults.push({
    id: s.id,
    network: s.network,
    namespace: s.namespace,
    keyType: s.keyType,
    category: s.category,
    ours: before,
    oursAfter: drift ? after : 'same as before',
    hosted: {
      ownerOk: ownerAnswer.ok,
      owner: ownerAnswer.ok ? hOwner : ownerAnswer.value,
      agentOk: agentAnswer?.ok ?? null,
      agent:
        agentAnswer === null
          ? 'not asked (neither side found a binding)'
          : agentAnswer.ok
            ? hAgent
            : agentAnswer.value,
      rawOwner: ownerAnswer.value,
      rawAgent: agentAnswer?.value ?? null,
    },
    agree: { owner: agreeOwner, agent: agreeAgent },
    drift,
  });
  console.log(
    `${s.id} [${s.namespace}] owner:${agreeOwner} agent:${agreeAgent}${drift ? ' (state moved during the run)' : ''}`,
  );
}

// ---- the card check against check-badge
const badgeResults: Record<string, unknown>[] = [];
const fetchCard = createCardFetcher();
for (const [network, list] of [
  ['mainnet', mainnetBadges],
  ['testnet', testnetBadges],
] as const) {
  const config = NETWORK_CONFIGS[network];
  const reader = readerOf(network);
  for (const token of list.split(',').filter((t) => t !== '')) {
    if (requestsMade() >= STOP_AT + 4) break;
    const badge = badgeShort(config.registry, token);
    const ours = await checkAgentCard({
      reader,
      registry: config.registry,
      genesisHash: config.genesisHash,
      token,
      fetchCard,
    });
    const answer = await hostedRequest(
      `check-badge ${network} ${token}`,
      `${MCP_BASE}/v1/check-badge/${badge}?network=${network}`,
      {
        headers: { accept: 'application/json' },
      },
    );
    let hosted: Json = null;
    try {
      hosted = JSON.parse(answer.text) as Json;
    } catch {
      hosted = { raw: answer.text.slice(0, 300) };
    }
    const checks = (hosted?.['checks'] ?? {}) as Record<string, boolean>;
    const row = {
      network,
      token,
      badge,
      ours: {
        agentStatus: ours.agentStatus,
        match: ours.match,
        fetch: ours.fetch.ok ? 'ok' : `${ours.fetch.error}`,
        badgeValid: ours.badge.valid,
        issues: ours.badge.issues,
        cardIssues: ours.cardIssues,
      },
      hostedStatus: answer.status,
      hosted: {
        badgeValid: hosted?.['badge_valid'] ?? null,
        checks,
        issues: hosted?.['issues'] ?? null,
        error: hosted?.['error'] ?? null,
      },
      agree: {
        badgeValid:
          typeof hosted?.['badge_valid'] === 'boolean' ? ours.badge.valid === hosted['badge_valid'] : null,
        hashMatch:
          typeof checks['hash_matches_on_chain'] === 'boolean'
            ? ours.match === checks['hash_matches_on_chain']
            : null,
        active:
          typeof checks['status_active'] === 'boolean'
            ? (ours.agentStatus === 'Active') === checks['status_active']
            : null,
      },
    };
    badgeResults.push(row);
    console.log(
      `${network} ${token} badge ours=${ours.badge.valid} hosted=${String(hosted?.['badge_valid'])}`,
    );
  }
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `${JSON.stringify({ at: new Date().toISOString(), hostedRequests: requestsMade(), keyResults, badgeResults }, null, 1)}\n`,
);
console.log(`written to ${out}; hosted requests made in all: ${requestsMade()} of ${MAX_REQUESTS}`);
