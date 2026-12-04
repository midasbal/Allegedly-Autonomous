// Read only. Resolves a chosen set of REAL mainnet agents with our own resolver at ONE pinned finalized block, under the trusted
// mainnet modules: the key status (under eip155:1 and the legacy eip155), the agent and its owner, and the card evidence (the card
// is fetched from the open internet by the SSRF-guarded fetcher). Every chain read and every card fetch is recorded, so the same
// resolution can be replayed offline from the fixture. Nothing is sent to a chain.
//
//   node --import tsx scripts/mainnet-resolve.ts <scan.jsonl> <evidence out.json> <fixture out.json>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  NETWORK_CONFIGS,
  addressOfCompressedKey,
  bytesToHex,
  checkAgentCard,
  compressPublicKey,
  hexToBytes,
  readAgentOfWithKey,
  readKeyStatus,
  readerFromEnv,
  type CardEvidence,
  type CardFetcher,
  type FetchedCard,
} from '../src/index.js';
import { createCardFetcher } from '../src/node.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const [scanPath, evidencePath, fixturePath] = process.argv.slice(2);
if (scanPath === undefined || evidencePath === undefined || fixturePath === undefined)
  throw new Error('give the scan file, the evidence file and the fixture file');
const config = NETWORK_CONFIGS.mainnet;

interface ScanLine {
  n: number;
  token: string;
  found: boolean;
  status?: Record<string, unknown>;
  owner?: string;
  uri?: string | null;
  hasMetadataHash?: boolean;
  ext?: {
    kind?: { Cis8?: { key_type: string; namespace: string; public_key: (string | number)[] }[] };
  } | null;
}
const scan = readFileSync(scanPath, 'utf8')
  .split('\n')
  .filter((l) => l.trim() !== '')
  .map((l) => JSON.parse(l) as ScanLine)
  .filter((l) => l.found);
const pinnedFile = JSON.parse(readFileSync(`${scanPath}.block`, 'utf8')) as {
  block: { hash: string; height: string };
};
const statusOf = (l: ScanLine): string => Object.keys(l.status ?? {})[0] ?? '?';
const keyOf = (l: ScanLine) => l.ext?.kind?.Cis8?.[0] ?? null;
const hostOf = (uri: string): string => {
  try {
    return new URL(uri).host;
  } catch {
    return 'bad';
  }
};

// ---- the choice: agents with a key under eip155:1 (from different hosts), agents with a card (from different hosts), and the
// agents the registry reports as Revoked or with an EVM key under another chain, so refusals are in the set too
const picked = new Map<string, { line: ScanLine; why: string[] }>();
const pick = (line: ScanLine | undefined, why: string): void => {
  if (line === undefined) return;
  const entry = picked.get(line.token) ?? { line, why: [] };
  entry.why.push(why);
  picked.set(line.token, entry);
};
const hostsSeen = new Set<string>();
for (const line of scan) {
  const key = keyOf(line);
  if (key === null || key.namespace !== 'eip155:1' || statusOf(line) !== 'Active') continue;
  const host = hostOf(line.uri ?? '');
  if (hostsSeen.has(`key:${host}`) && hostsSeen.size > 3) continue;
  hostsSeen.add(`key:${host}`);
  pick(line, 'key under eip155:1');
  if (picked.size >= 7) break;
}
const cardHosts = new Set<string>();
for (const line of scan) {
  if (statusOf(line) !== 'Active' || !line.uri || !line.hasMetadataHash) continue;
  const host = hostOf(line.uri);
  if (cardHosts.has(host)) continue;
  cardHosts.add(host);
  pick(line, `card at ${host}`);
  if (cardHosts.size >= 6) break;
}
for (const line of scan.filter((l) => statusOf(l) === 'Revoked').slice(0, 2)) pick(line, 'revoked agent');
pick(
  scan.find((l) => keyOf(l)?.namespace === 'eip155:50'),
  'EVM key under another chain (eip155:50)',
);
pick(
  scan.find((l) => keyOf(l)?.namespace === 'ed25519' || keyOf(l)?.key_type === 'ed25519'),
  'key that is not an EVM key (ed25519)',
);
pick(
  scan.find((l) => keyOf(l)?.key_type === 'secp256k1-compressed' && keyOf(l)?.namespace === 'eip155:1'),
  'key registered compressed under eip155:1',
);
pick(
  scan.find((l) => keyOf(l)?.key_type === 'secp256k1-uncompressed' && keyOf(l)?.namespace === 'eip155:1'),
  'key registered uncompressed under eip155:1',
);

// ---- the resolution, recorded
const live = readerFromEnv(process.env, 'mainnet');
const recording = new RecordingChainReader(live);
const cards: Record<string, FetchedCard | { ok: false; error: string; detail: string }> = {};
const realFetch = createCardFetcher();
const recordingFetch: CardFetcher = async (url) => {
  const answer = await realFetch(url);
  cards[url] = answer.ok
    ? ({
        ok: true,
        bytesBase64: Buffer.from(answer.bytes).toString('base64'),
        finalUrl: answer.finalUrl,
        redirects: answer.redirects,
      } as never)
    : (answer as never);
  return answer;
};
const block = await recording.blockInfo(pinnedFile.block.hash);
if (!block.finalized) throw new Error('the pinned block is not finalized');
console.log(
  `mainnet, pinned finalized block ${block.height} ${block.hash.slice(0, 16)}...; resolving ${picked.size} agents`,
);
const nowUnix = Math.floor(Date.now() / 1000);

const results: Record<string, unknown>[] = [];
for (const { line, why } of picked.values()) {
  const agent = await readAgentOfWithKey(recording, config.registry, line.token, block.hash);
  const external = agent.externalKey;
  let keyStatus: Record<string, unknown> | null = null;
  let keyNote = 'the agent has no CIS-8 key';
  if (external !== null) {
    keyNote = `${external.keyType} key under ${external.namespace}`;
    if (/^secp256k1/.test(external.keyType)) {
      const bytes = hexToBytes(`0x${external.publicKey}`);
      const compressed = bytes.length === 33 ? external.publicKey : bytesToHex(compressPublicKey(bytes));
      const status = await readKeyStatus({
        reader: recording,
        registry: config.registry,
        publicKey: compressed,
        namespaces: ['eip155:1', 'eip155'],
        trustedModules: config.trustedModules,
        block,
      });
      keyStatus = {
        address: addressOfCompressedKey(compressed),
        compressed,
        modules: status.modules,
        views: status.views.map((v) => ({
          namespace: v.namespace,
          key: v.key,
          agent:
            v.agent === null
              ? null
              : { tokenId: v.agent.tokenId, status: v.agent.status, owner: v.agent.owner },
        })),
        selected: status.decoded?.selected ?? null,
        verdict: status.verdict,
      };
    } else keyNote = `${keyNote}: not an EVM key, so the EVM key lookup does not apply`;
  }
  let card: CardEvidence | null = null;
  if (agent.record?.agentUri) {
    card = await checkAgentCard({
      reader: recording,
      registry: config.registry,
      genesisHash: config.genesisHash,
      token: line.token,
      blockHash: block.hash,
      fetchCard: recordingFetch,
      nowUnix,
    });
  }
  results.push({
    token: line.token,
    selected: why,
    agent: agent.record,
    externalKey: external === null ? null : { namespace: external.namespace, keyType: external.keyType },
    keyNote,
    keyStatus,
    card:
      card === null
        ? null
        : {
            agentStatus: card.agentStatus,
            agentUri: card.agentUri,
            metadataHash: card.metadataHash,
            servedSha256: card.servedSha256,
            match: card.match,
            fetch: card.fetch,
            badge: card.badge,
            cardName: card.card?.name ?? null,
            cardRegistrations: card.card?.registrations ?? null,
            cardIssues: card.cardIssues,
          },
    cardEvidenceFull: card,
  });
  console.log(
    `${line.token} ${statusOf(line)} ${keyNote}: ${keyStatus === null ? 'no key status' : (keyStatus['verdict'] as { decision: string; reason: string }).decision + ' ' + (keyStatus['verdict'] as { reason: string }).reason}; card ${card === null ? 'none' : card.fetch.ok ? (card.match ? 'hash matches' : 'hash differs') : `not fetched (${card.fetch.error})`}`,
  );
}

mkdirSync(dirname(evidencePath), { recursive: true });
mkdirSync(dirname(fixturePath), { recursive: true });
const expected = results.map((r) => ({
  token: r['token'],
  agent: r['agent'],
  keyStatus: r['keyStatus'],
  card: r['cardEvidenceFull'],
}));
writeFileSync(
  evidencePath,
  `${JSON.stringify({ network: 'mainnet', block, nowUnix, results: results.map(({ cardEvidenceFull: _full, ...rest }) => rest) }, null, 2)}\n`,
);
writeFileSync(
  fixturePath,
  `${JSON.stringify(
    {
      recorded:
        'RECORDED read only from the live Concordium mainnet and the open internet by scripts/mainnet-resolve.ts. Do not edit by hand.',
      network: 'mainnet',
      block: { hash: block.hash, height: block.height },
      nowUnix,
      tokens: results.map((r) => ({ token: r['token'], selected: r['selected'] })),
      cards,
      expected,
      calls: recording.calls,
    },
    null,
    1,
  )}\n`,
);
console.log(
  `wrote ${evidencePath} and ${fixturePath} (${recording.calls.length} recorded chain calls, ${Object.keys(cards).length} card fetches)`,
);
