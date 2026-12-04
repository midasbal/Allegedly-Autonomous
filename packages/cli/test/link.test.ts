import { describe, expect, it } from 'vitest';
import { EXIT, run, type CliContext } from '../src/index.js';
import { printable } from '../src/printable.js';
import { loadLinkFixture, recordedCards, recordedEvm } from '../../core/test/support/link-fixture.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';

// `allegedly link check` over the link RECORDED from the live chains (packages/core/test/fixtures/live-stage5/link-demo-agent.json).
const fixture = loadLinkFixture();
const rpcsAsked: string[] = [];
const finalitiesAsked: string[] = [];

function harness(over: { wallet?: string; chainId?: number } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    env: {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: () => Promise.reject(new Error('no files')),
    writeText: () => Promise.reject(new Error('no files')),
    now: () => new Date(fixture.nowUnix * 1000),
    makeReader: () => new RecordedChainReader(fixture.calls),
    makeEvm: (rpcUrl, finality) => {
      rpcsAsked.push(rpcUrl);
      finalitiesAsked.push(finality);
      return recordedEvm(fixture, over);
    },
    fetchCard: recordedCards(fixture),
  };
  return { ctx, out: () => out.join(''), err: () => err.join('') };
}

describe('allegedly link check', () => {
  it('prints both sides, passes every check, and exits 0 for the linked demo agent', async () => {
    const h = harness();
    const code = await run(['link', 'check', '6b06000000000000'], h.ctx);
    expect(code, h.err()).toBe(EXIT.ok);
    const out = h.out();
    expect(out).toContain('CIS-8004 side, Concordium testnet');
    expect(out).toContain('ERC-8004 side, EVM chain 84532');
    expect(out).toContain('agent 11050');
    expect(out).toContain('wallet    0xE81625BE335770eC6bCEfe625bA1E1a44C8620a5');
    expect(out).toContain(
      'owner     0xE829A8E324b1B0c65d7E2031aDb479939089adE6  (the link proves nothing about this account)',
    );
    expect(out).toContain('PASS  link.cis_to_erc');
    expect(out).toContain('PASS  link.erc_to_cis');
    expect(out).toContain('result: LINKED');
    expect(out).toContain('nothing about who owns the ERC-8004 agent token');
    expect(out).not.toContain('FAIL');
  });

  it('takes the token as the badge or its CAIP-19 form, and defaults to Base Sepolia and the finalized block', async () => {
    // the demo agent's badge, and its canonical CAIP-19 form, name the same agent as its token id
    for (const text of [
      'JyP9VuYD1ArDoYjJNBx8m',
      'ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:JyP9VuYD1ArDoYjJNBx8m',
    ]) {
      const named = harness();
      expect(await run(['link', 'check', text, '--json'], named.ctx), text).toBe(EXIT.ok);
      expect((JSON.parse(named.out()) as { token: string }).token).toBe('6b06000000000000');
    }
    // another agent's badge (token 0) is read for that agent, which the recording does not hold: refused, never linked
    const stranger = harness();
    expect(await run(['link', 'check', 'JyP9TtQC3HCNrTYR3sc2T'], stranger.ctx)).toBe(EXIT.refused);
    const h = harness();
    await run(['link', 'check', '6b06000000000000'], h.ctx);
    expect(rpcsAsked.at(-1)).toBe('https://sepolia.base.org');
    expect(finalitiesAsked.at(-1)).toBe('finalized');
    // a sooner read is asked for by name, never taken by default
    await run(['link', 'check', '6b06000000000000', '--evm-finality', 'safe'], harness().ctx);
    expect(finalitiesAsked.at(-1)).toBe('safe');
  });

  it('prints the report as JSON with --json', async () => {
    const h = harness();
    expect(await run(['link', 'check', '6b06000000000000', '--json'], h.ctx)).toBe(EXIT.ok);
    const parsed = JSON.parse(h.out()) as { ok: boolean; kind: string; erc: { agentId: string }[] };
    expect(parsed).toMatchObject({ ok: true, kind: 'two-way-link-check' });
    expect(parsed.erc[0]!.agentId).toBe('11050');
  });

  it('exits 1 and says NOT LINKED when the ERC-8004 wallet is another address', async () => {
    const h = harness({ wallet: '0xE829A8E324b1B0c65d7E2031aDb479939089adE6' });
    const code = await run(['link', 'check', '6b06000000000000'], h.ctx);
    expect(code).toBe(EXIT.refused);
    expect(h.out()).toContain('FAIL');
    expect(h.out()).toContain('wallet_is_key');
    expect(h.out()).toContain('result: NOT LINKED');
  });

  it('exits 1 when the node is on another EVM chain', async () => {
    const h = harness({ chainId: 1 });
    expect(await run(['link', 'check', '6b06000000000000'], h.ctx)).toBe(EXIT.refused);
    expect(h.out()).toContain('NOT LINKED');
  });

  it('exits 1, and says a chain could not be read, when the Concordium node has no answer', async () => {
    const h = harness();
    h.ctx.makeReader = () => new RecordedChainReader([]);
    expect(await run(['link', 'check', '6b06000000000000'], h.ctx)).toBe(EXIT.refused);
    expect(h.err()).toContain('could not be read');
  });

  it.each([
    ['no token', ['link', 'check']],
    ['two tokens', ['link', 'check', '6b06000000000000', '6b06000000000001']],
    ['mainnet', ['link', 'check', '6b06000000000000', '--network', 'mainnet']],
    ['a finality that is not offered', ['link', 'check', '6b06000000000000', '--evm-finality', 'soon']],
    ['an RPC that is not http', ['link', 'check', '6b06000000000000', '--evm-rpc', 'file:///etc/passwd']],
    ['a token that is not a token', ['link', 'check', 'not-a-token']],
    ['an unknown subcommand', ['link', 'make']],
  ])('exits 2 for %s', async (_name, args) => {
    const h = harness();
    expect(await run(args, h.ctx)).toBe(EXIT.usage);
  });
});

describe('text from the outside is printed safely', () => {
  it('replaces control, escape and bidirectional characters, and cuts a long string', () => {
    const text = `a${String.fromCodePoint(0x1b)}[31mb${String.fromCodePoint(0x202e)}c${String.fromCodePoint(0x7)}d`;
    const shown = printable(text);
    expect(shown).toBe('a?[31mb?c?d');
    expect(printable('x'.repeat(500), 50)).toBe(`${'x'.repeat(50)}...`);
  });
});
