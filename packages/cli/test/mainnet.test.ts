import { describe, expect, it } from 'vitest';
import { EXIT, run, type CliContext } from '../src/index.js';
import { loadMainnetFixture, recordedFetcher } from '../../core/test/support/mainnet-fixture.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';

// `allegedly key status` and `allegedly card check` with --network mainnet, over the reads RECORDED from the live mainnet (see
// packages/core/test/fixtures/mainnet/stage5-reads.json). Offline: the reader and the card fetcher play back the recording.
const fixture = loadMainnetFixture();
const networksAsked: (string | undefined)[] = [];

function harness() {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    env: {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: () => Promise.reject(new Error('no files')),
    writeText: () => Promise.reject(new Error('no files')),
    now: () => new Date(fixture.nowUnix * 1000),
    makeReader: (_env, network) => {
      networksAsked.push(network);
      return new RecordedChainReader(fixture.calls);
    },
    fetchCard: recordedFetcher(fixture),
  };
  return { ctx, out: () => out.join(''), err: () => err.join('') };
}

const accepted = fixture.expected.find((e) => e.token === '0e02000000000000')!;
const compressed = accepted.keyStatus!['compressed'] as string;

describe('allegedly key status --network mainnet', () => {
  it('resolves a real mainnet key to its agent and its owner, under the trusted mainnet modules, at a pinned block', async () => {
    const h = harness();
    const code = await run(
      ['key', 'status', '--network', 'mainnet', '--public-key', compressed, '--block', fixture.block.hash],
      h.ctx,
    );
    expect(code, h.err()).toBe(EXIT.ok);
    expect(networksAsked.at(-1)).toBe('mainnet');
    const out = h.out();
    expect(out).toContain('network      mainnet');
    expect(out).toContain(`height ${fixture.block.height}`);
    expect(out).toContain('(finalized, pinned)');
    expect(out).toContain('keyRegistry runs');
    expect(out).toContain('trusted');
    expect(out).toContain('eip155:1');
    expect(out).toContain(`selected     eip155:1, token ${accepted.token}`);
    expect(out).toContain('verdict      accept: accountable');
  });

  it('checks eip155:1 and the legacy eip155 by default on mainnet (not Base Sepolia)', async () => {
    const h = harness();
    await run(
      [
        'key',
        'status',
        '--network',
        'mainnet',
        '--public-key',
        compressed,
        '--block',
        fixture.block.hash,
        '--json',
      ],
      h.ctx,
    );
    const parsed = JSON.parse(h.out()) as { namespaces: string[]; network: string };
    expect(parsed.namespaces).toEqual(['eip155:1', 'eip155']);
    expect(parsed.network).toBe('mainnet');
  });

  it('refuses a key that is bound under another chain, and exits 1', async () => {
    const other = fixture.expected.find((e) => e.token === '670c000000000000')!;
    const h = harness();
    const code = await run(
      [
        'key',
        'status',
        '--network',
        'mainnet',
        '--public-key',
        other.keyStatus!['compressed'],
        '--block',
        fixture.block.hash,
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.out()).toContain('verdict      refuse: key_not_bound');
  });

  it('refuses a block that is not a hash, a network that is not offered, and an EVM address', async () => {
    for (const args of [
      ['key', 'status', '--public-key', compressed, '--block', 'xyz'],
      ['key', 'status', '--public-key', compressed, '--network', 'devnet'],
      ['key', 'status', '--public-key', '0x1234567890123456789012345678901234567890'],
      ['key', 'status'],
      ['key', 'mint'],
    ]) {
      const h = harness();
      expect(await run(args, h.ctx), args.join(' ')).toBe(EXIT.usage);
    }
  });

  it('says the registry could not be read, and exits 1, when the node has no answer', async () => {
    const h = harness();
    h.ctx.makeReader = () => new RecordedChainReader([]);
    const code = await run(['key', 'status', '--network', 'mainnet', '--public-key', compressed], h.ctx);
    expect(code).toBe(EXIT.refused);
    expect(h.err()).toContain('could not be read');
  });
});

describe('allegedly card check --network mainnet', () => {
  it('checks the card of a real mainnet agent against the hash pinned on the mainnet chain', async () => {
    const h = harness();
    const code = await run(
      ['card', 'check', '0e02000000000000', '--network', 'mainnet', '--block', fixture.block.hash],
      h.ctx,
    );
    expect(code, h.err()).toBe(EXIT.ok);
    expect(networksAsked.at(-1)).toBe('mainnet');
    expect(h.out()).toContain('BADGE         VALID');
    expect(h.out()).toContain('MATCH');
    expect(h.out()).toContain('agentcards.site');
  });

  it('exits 1 for a mainnet agent whose served card does not hash to the pinned hash', async () => {
    const h = harness();
    const code = await run(
      ['card', 'check', '0300000000000000', '--network', 'mainnet', '--block', fixture.block.hash],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.out()).toContain('DOES NOT MATCH');
    expect(h.out()).toContain('BADGE         NOT VALID');
  });

  it('exits 1 for a mainnet agent whose card address is not https, and says why', async () => {
    const h = harness();
    const code = await run(
      ['card', 'check', '2400000000000000', '--network', 'mainnet', '--block', fixture.block.hash],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.out()).toContain('not_https');
  });

  it('refuses a testnet badge on mainnet: a badge names its registry', async () => {
    const h = harness();
    // the testnet demo badge
    const code = await run(['card', 'check', 'JyP9VuYD1ArDoYjJNBx8m', '--network', 'mainnet'], h.ctx);
    expect(code).toBe(EXIT.usage);
  });
});
