// Test support: the live two-way link, RECORDED by scripts/record-link.ts, replayed offline. Nothing here reaches a network.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { toFunctionSelector } from 'viem';
import type { CardFetcher } from '../../src/card.js';
import { checkLink, type EvmCaller, type LinkReport } from '../../src/link.js';
import { NETWORK_CONFIGS } from '../../src/networks.js';
import { FIXTURES_DIR } from './fixtures.js';
import { RecordedChainReader, type RecordedCall } from './recorded-reader.js';

export interface LinkFixture {
  recorded: string;
  token: string;
  nowUnix: number;
  evm: {
    chainId: number;
    pinned: { number: string; hash: string };
    calls: ({ to: string; data: string; blockNumber: string } & ({ result: string } | { reverted: true }))[];
  };
  cards: Record<
    string,
    | { ok: true; bytesBase64: string; finalUrl: string; redirects: number }
    | { ok: false; error: string; detail: string }
  >;
  calls: RecordedCall[];
  expected: LinkReport;
}

const GET_AGENT_WALLET = toFunctionSelector('getAgentWallet(uint256)');
export const FIXTURE_FILE = 'live-stage5/link-demo-agent.json';
export const loadLinkFixture = (): LinkFixture =>
  JSON.parse(readFileSync(resolve(FIXTURES_DIR, FIXTURE_FILE), 'utf8')) as LinkFixture;

export const recordedEvm = (
  fixture: LinkFixture,
  over: { chainId?: number; wallet?: string } = {},
): EvmCaller => ({
  chainId: () => Promise.resolve(over.chainId ?? fixture.evm.chainId),
  pinnedBlock: () => Promise.resolve(fixture.evm.pinned),
  call: ({ to, data, blockNumber }) => {
    const found = fixture.evm.calls.find(
      (c) => c.to.toLowerCase() === to.toLowerCase() && c.data === data && c.blockNumber === blockNumber,
    );
    if (found === undefined) return Promise.reject(new Error('not recorded'));
    if ('reverted' in found) return Promise.reject(new Error('execution reverted'));
    // a test can swap what getAgentWallet answers
    if (over.wallet !== undefined && data.startsWith(GET_AGENT_WALLET))
      return Promise.resolve(`0x${'0'.repeat(24)}${over.wallet.slice(2).toLowerCase()}`);
    return Promise.resolve(found.result);
  },
});

export const recordedCards =
  (fixture: LinkFixture, over: Record<string, Uint8Array> = {}): CardFetcher =>
  (url) => {
    const swapped = over[url];
    if (swapped !== undefined)
      return Promise.resolve({ ok: true, bytes: swapped, finalUrl: url, redirects: 0 });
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

export const replayLink = (
  fixture: LinkFixture,
  over: { evm?: EvmCaller; cards?: CardFetcher; calls?: RecordedCall[] } = {},
): Promise<LinkReport> =>
  checkLink({
    reader: new RecordedChainReader(over.calls ?? fixture.calls),
    network: NETWORK_CONFIGS.testnet,
    evm: over.evm ?? recordedEvm(fixture),
    token: fixture.token,
    fetchCard: over.cards ?? recordedCards(fixture),
    nowUnix: fixture.nowUnix,
  });
