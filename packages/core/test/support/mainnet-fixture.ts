// Test support: the Stage 5 mainnet reads, RECORDED from the live Concordium mainnet and the open internet by
// scripts/mainnet-resolve.ts, replayed offline. Nothing here reaches a network.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { bytesToHex, hexToBytes } from '../../src/bytes.js';
import { checkAgentCard, type CardEvidence, type CardFetcher } from '../../src/card.js';
import { readKeyStatus } from '../../src/key-status.js';
import { NETWORK_CONFIGS, type TrustedModules } from '../../src/networks.js';
import { addressOfCompressedKey } from '../../src/payee.js';
import { readAgentOfWithKey } from '../../src/registry.js';
import { FIXTURES_DIR } from './fixtures.js';
import { RecordedChainReader, type RecordedCall } from './recorded-reader.js';

export interface MainnetFixture {
  recorded: string;
  network: 'mainnet';
  block: { hash: string; height: string };
  nowUnix: number;
  tokens: { token: string; selected: string[] }[];
  cards: Record<
    string,
    | { ok: true; bytesBase64: string; finalUrl: string; redirects: number }
    | { ok: false; error: string; detail: string }
  >;
  expected: {
    token: string;
    agent: unknown;
    keyStatus: Record<string, any> | null;
    card: CardEvidence | null;
  }[];
  calls: RecordedCall[];
}

export const loadMainnetFixture = (): MainnetFixture =>
  JSON.parse(readFileSync(resolve(FIXTURES_DIR, 'mainnet/stage5-reads.json'), 'utf8')) as MainnetFixture;

/** The recorded card fetches, as a CardFetcher. A URL that was not fetched in the recording fails closed. */
export const recordedFetcher =
  (fixture: MainnetFixture): CardFetcher =>
  (url) => {
    const found = fixture.cards[url];
    if (found === undefined) return Promise.resolve({ ok: false, error: 'network', detail: 'not recorded' });
    return Promise.resolve(
      found.ok
        ? {
            ok: true,
            bytes: new Uint8Array(Buffer.from(found.bytesBase64, 'base64')),
            finalUrl: found.finalUrl,
            redirects: found.redirects,
          }
        : ({ ok: false, error: found.error, detail: found.detail } as never),
    );
  };

const config = NETWORK_CONFIGS.mainnet;

/** What scripts/mainnet-resolve.ts computed for one token, recomputed from the recorded reads. */
export async function recompute(
  fixture: MainnetFixture,
  token: string,
  options: { trustedModules?: TrustedModules } = {},
): Promise<{ agent: unknown; keyStatus: Record<string, any> | null; card: CardEvidence | null }> {
  const reader = new RecordedChainReader(fixture.calls);
  const block = await reader.blockInfo(fixture.block.hash);
  const agent = await readAgentOfWithKey(reader, config.registry, token, block.hash);
  const external = agent.externalKey;
  let keyStatus: Record<string, any> | null = null;
  if (external !== null && /^secp256k1/.test(external.keyType)) {
    const bytes = hexToBytes(`0x${external.publicKey}`);
    const expected = fixture.expected.find((e) => e.token === token)?.keyStatus;
    const compressed: string = expected?.['compressed'] ?? bytesToHex(bytes);
    const status = await readKeyStatus({
      reader,
      registry: config.registry,
      publicKey: compressed,
      namespaces: ['eip155:1', 'eip155'],
      trustedModules: options.trustedModules ?? config.trustedModules,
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
  }
  const card = agent.record?.agentUri
    ? await checkAgentCard({
        reader,
        registry: config.registry,
        genesisHash: config.genesisHash,
        token,
        blockHash: block.hash,
        fetchCard: recordedFetcher(fixture),
        nowUnix: fixture.nowUnix,
      })
    : null;
  return { agent: agent.record, keyStatus, card };
}
