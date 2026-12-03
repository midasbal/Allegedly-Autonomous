import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BADGE_EXTENSION_URI,
  badgeCaip19,
  badgeShort,
  sha256Hex,
  type CardFetcher,
  type ChainReader,
} from '@allegedly-autonomous/core';
import { EXIT, run, type CliContext } from '../src/index.js';
import { FIXTURES_DIR } from '../../core/test/support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from '../../core/test/support/recorded-reader.js';

// The registry reads are RECORDED from the live testnet (a real agent with an agent_uri and a metadata_hash). The served card
// is constructed, and the pinned hash in the decoded answer is replaced where a test needs a match.
interface AgentFixture {
  registry: {
    keyRegistry: { index: string; subindex: string };
    agentRegistry: { index: string; subindex: string };
  };
  token: string;
  block: { hash: string; height: string };
  calls: RecordedCall[];
}
const fixture = JSON.parse(
  readFileSync(resolve(FIXTURES_DIR, 'agent-ext/testnet-agent-0.json'), 'utf8'),
) as AgentFixture;
const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const SHORT = badgeShort(fixture.registry as never, fixture.token);
const card = (tokenAddress: string): Uint8Array =>
  new TextEncoder().encode(
    JSON.stringify({
      name: 'CLI Test Agent',
      x402Support: true,
      services: [{ name: 'A2A', endpoint: 'https://agent.example/card.json' }],
      capabilities: { extensions: [{ uri: BADGE_EXTENSION_URI, params: { tokenAddress } }] },
    }),
  );

function readerWithHash(hashHex: string): ChainReader {
  const base = new RecordedChainReader(fixture.calls);
  return {
    genesisHash: () => base.genesisHash(),
    finalizedBlock: () => base.finalizedBlock(),
    blockInfo: (hash) =>
      Promise.resolve({ hash, height: fixture.block.height, slotTime: 'x', finalized: true }),
    moduleRefAt: (c, b) => base.moduleRefAt(c, b),
    encodeParameter: (a) => base.encodeParameter(a),
    invoke: (a) => base.invoke(a),
    decodeReturn: async (a) => {
      const decoded = (await base.decodeReturn(a)) as { Some: Record<string, unknown>[] };
      if (a.entrypoint !== 'agentOf') return decoded;
      const copy = structuredClone(decoded);
      copy.Some[0]!['metadata_hash'] = {
        Some: [(hashHex.match(/../g) ?? []).map((h) => String(parseInt(h, 16)))],
      };
      return copy;
    },
  };
}

function harness(reader: ChainReader, fetchCard: CardFetcher) {
  const out: string[] = [];
  const err: string[] = [];
  const fetched: string[] = [];
  const ctx: CliContext = {
    env: {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: () => Promise.reject(new Error('no files')),
    writeText: () => Promise.reject(new Error('no files')),
    now: () => new Date('2026-12-03T12:00:00Z'),
    makeReader: () => reader,
    fetchCard: (url) => (fetched.push(url), fetchCard(url)),
  };
  return { ctx, out: () => out.join(''), err: () => err.join(''), fetched };
}
const serving =
  (bytes: Uint8Array): CardFetcher =>
  (url) =>
    Promise.resolve({ ok: true, bytes, finalUrl: url, redirects: 0 });

describe('allegedly card check', () => {
  it('says the badge is valid, exits 0, and labels the result as evidence', async () => {
    const bytes = card(badgeCaip19(GENESIS, SHORT));
    const h = harness(readerWithHash(sha256Hex(bytes)), serving(bytes));
    expect(await run(['card', 'check', fixture.token], h.ctx)).toBe(EXIT.ok);
    expect(h.out()).toContain('BADGE         VALID');
    expect(h.out()).toContain('MATCH');
    expect(h.out()).toContain('CLI Test Agent');
    expect(h.out()).toContain(`badge         ${SHORT}`);
    expect(h.out()).toContain('not reproducible');
    expect(h.out()).toContain('never an input to a payment verdict');
    expect(h.out()).toContain('does not say that anyone has been identity-verified');
    expect(h.fetched).toHaveLength(1);
  });

  it('takes the token as the badge string or as its CAIP-19 form, and finds the same agent', async () => {
    const bytes = card(SHORT);
    for (const text of [fixture.token, SHORT, badgeCaip19(GENESIS, SHORT)]) {
      const h = harness(readerWithHash(sha256Hex(bytes)), serving(bytes));
      expect(await run(['card', 'check', text], h.ctx), text).toBe(EXIT.ok);
    }
  });

  it('exits 1 and says why when the served card does not hash to the pinned hash', async () => {
    const bytes = card(badgeCaip19(GENESIS, SHORT));
    const h = harness(readerWithHash(sha256Hex(new TextEncoder().encode('something else'))), serving(bytes));
    expect(await run(['card', 'check', fixture.token], h.ctx)).toBe(EXIT.refused);
    expect(h.out()).toContain('DOES NOT MATCH');
    expect(h.out()).toContain('BADGE         NOT VALID');
    expect(h.out()).toContain('does not hash to the on-chain metadata_hash');
  });

  it('exits 1 when the card names another token', async () => {
    const bytes = card(badgeShort(fixture.registry as never, '0100000000000000'));
    const h = harness(readerWithHash(sha256Hex(bytes)), serving(bytes));
    expect(await run(['card', 'check', fixture.token], h.ctx)).toBe(EXIT.refused);
    expect(h.out()).toContain('names another token');
  });

  it('exits 1 and names the reason when the fetch is refused', async () => {
    const h = harness(readerWithHash('00'.repeat(32)), () =>
      Promise.resolve({
        ok: false,
        error: 'blocked_address',
        detail: 'the host resolves to an address that is not public',
      }),
    );
    expect(await run(['card', 'check', fixture.token], h.ctx)).toBe(EXIT.refused);
    expect(h.out()).toContain('not done: blocked_address');
  });

  it('prints the evidence record as JSON with --json', async () => {
    const bytes = card(SHORT);
    const h = harness(readerWithHash(sha256Hex(bytes)), serving(bytes));
    expect(await run(['card', 'check', fixture.token, '--json'], h.ctx)).toBe(EXIT.ok);
    const record = JSON.parse(h.out()) as Record<string, unknown>;
    expect(record).toMatchObject({
      kind: 'agent-card-evidence',
      reproducible: false,
      match: true,
      token: fixture.token,
      fetchedAtUnix: Date.parse('2026-12-03T12:00:00Z') / 1000,
    });
    expect((record['badge'] as { valid: boolean }).valid).toBe(true);
  });

  it.each([
    ['no token', ['card', 'check']],
    ['two tokens', ['card', 'check', '0000000000000000', '0000000000000001']],
    ['a token that is not a token', ['card', 'check', 'xyz']],
    ['an uppercase token id', ['card', 'check', 'ABCDEF0123456789']],
    ['a short token id', ['card', 'check', '00000000']],
    [
      'a network that is not testnet or mainnet',
      ['card', 'check', '0000000000000000', '--network', 'devnet'],
    ],
    ['a block that is not a hash', ['card', 'check', '0000000000000000', '--block', 'abc']],
    ['an unknown subcommand', ['card', 'frobnicate']],
    ['an unknown option', ['card', 'check', '0000000000000000', '--colour']],
    ['a badge for another network', ['card', 'check', `ccd:9dd9ca4d19e9393877d2c44b70f89acb/cis-2:${SHORT}`]],
  ])('exit 2 for %s, and nothing is fetched', async (_name, args) => {
    const h = harness(readerWithHash('00'.repeat(32)), serving(new Uint8Array()));
    expect(await run(args, h.ctx)).toBe(EXIT.usage);
    expect(h.fetched).toEqual([]);
  });

  it('exits 2 for a badge that belongs to another registry than the network it is checked on', async () => {
    const h = harness(readerWithHash('00'.repeat(32)), serving(new Uint8Array()));
    expect(await run(['card', 'check', SHORT, '--network', 'mainnet'], h.ctx)).toBe(EXIT.usage);
    expect(h.err()).toContain('another registry');
  });

  it('exits 1 with a plain message when the chain cannot be read, and fetches nothing', async () => {
    const h = harness(new RecordedChainReader([]), serving(new Uint8Array()));
    expect(await run(['card', 'check', fixture.token], h.ctx)).toBe(EXIT.refused);
    expect(h.err()).toContain('the chain could not be read');
    expect(h.fetched).toEqual([]);
  });

  it('is listed in the help', async () => {
    const h = harness(readerWithHash('00'.repeat(32)), serving(new Uint8Array()));
    await run([], h.ctx);
    expect(h.out()).toContain('card');
  });
});
