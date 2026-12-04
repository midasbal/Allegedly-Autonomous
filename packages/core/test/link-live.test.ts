import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/canonical-json.js';
import { LINK_NOTICE } from '../src/link.js';
import { loadLinkFixture, recordedCards, recordedEvm, replayLink } from './support/link-fixture.js';

// The two-way link of the demo agent (CIS-8004 token 6b06..., ERC-8004 agent 11050 on Base Sepolia), RECORDED from the live chains by
// scripts/record-link.ts after the card was published and both registries were updated, replayed OFFLINE from the recorded bytes.
const fixture = loadLinkFixture();
const FACILITATOR = '0xE829A8E324b1B0c65d7E2031aDb479939089adE6';
const DEMO_KEY = '0xE81625BE335770eC6bCEfe625bA1E1a44C8620a5';
const failing = (r: { checks: { name: string; result: string }[] }): string[] =>
  r.checks.filter((c) => c.result === 'fail').map((c) => c.name);

describe('the recorded live link', () => {
  it('replays to exactly the report the live run made', async () => {
    const report = await replayLink(fixture);
    expect(canonicalJson(report as never)).toBe(canonicalJson(fixture.expected as never));
    expect(report.ok).toBe(true);
  });

  it('shows the key as the ERC-8004 wallet and as the CIS-8 key of the CIS-8004 owner', async () => {
    const report = await replayLink(fixture);
    expect(report.cis.key?.address).toBe(DEMO_KEY);
    expect(report.erc).toHaveLength(1);
    expect(report.erc[0]).toMatchObject({
      chainId: '84532',
      registry: '0x8004A818BFB912233c491871b3d84c89A494BD9e',
      agentId: '11050',
      wallet: DEMO_KEY,
    });
    // the card the CIS-8004 agent pins is the document the ERC-8004 agent points at
    expect(report.erc[0]!.tokenUri).toBe(report.cis.agentUri);
  });

  it('shows who owns the ERC-8004 agent, the facilitator account, and says the link proves nothing about it', async () => {
    const report = await replayLink(fixture);
    expect(report.erc[0]!.owner).toBe(FACILITATOR);
    const owned = report.checks.find((c) => c.name.endsWith('.owner'))!;
    expect(owned.result).toBe('warn');
    expect(owned.detail).toContain(FACILITATOR);
    expect(owned.detail).toContain('proves nothing');
    // the owner is not the wallet: the key that signed is not the account that owns the agent token
    expect(report.erc[0]!.owner!.toLowerCase()).not.toBe(report.erc[0]!.wallet!.toLowerCase());
    expect(report.notice).toBe(LINK_NOTICE);
  });

  it('does not link when the ERC-8004 wallet is another address', async () => {
    const report = await replayLink(fixture, {
      evm: recordedEvm(fixture, { wallet: FACILITATOR }),
    });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual([expect.stringContaining('wallet_is_key')]);
  });

  it('does not link when the card that is served is not the card the owner pinned', async () => {
    const changed = new TextEncoder().encode('{"type":"x","name":"another card","registrations":[]}');
    const report = await replayLink(fixture, {
      cards: recordedCards(fixture, { [fixture.expected.cis.agentUri!]: changed }),
    });
    expect(report.ok).toBe(false);
    expect(failing(report)).toContain('cis.card_pinned');
  });

  it('does not link when the node is on another EVM chain', async () => {
    const report = await replayLink(fixture, { evm: recordedEvm(fixture, { chainId: 1 }) });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual([expect.stringContaining('.chain')]);
  });

  it('does not link when the EVM reads are not the recorded ones (the agent is not found)', async () => {
    const empty = { ...fixture, evm: { ...fixture.evm, calls: [] } };
    const report = await replayLink(fixture, { evm: recordedEvm(empty) });
    expect(report.ok).toBe(false);
  });

  it('read every EVM value at ONE block, named by its hash, the block the report names', async () => {
    const report = await replayLink(fixture);
    expect(report.evm!.block.hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(fixture.evm.calls).toHaveLength(3);
    for (const call of fixture.evm.calls) expect(call.blockHash).toBe(report.evm!.block.hash);
  });

  it('cannot be replayed without the Concordium reads: it fails closed instead of linking', async () => {
    await expect(replayLink(fixture, { calls: [] })).rejects.toBeDefined();
  });
});
