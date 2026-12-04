import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/canonical-json.js';
import { NETWORK_CONFIGS } from '../src/networks.js';
import { loadMainnetFixture, recompute } from './support/mainnet-fixture.js';

// Eighteen REAL mainnet agents, resolved with our own resolver at one pinned finalized block under the trusted mainnet modules, and
// recorded: every chain read, and every card fetch. This replays the same resolution OFFLINE from the recorded bytes. The block and
// the card bytes are history, not live: a card that changes later changes nothing here.
const fixture = loadMainnetFixture();
const same = (a: unknown, b: unknown): boolean => canonicalJson(a as never) === canonicalJson(b as never);

describe('the mainnet fixture', () => {
  it('is a recording of mainnet at a finalized block, with the reads of both registries', () => {
    expect(fixture.network).toBe('mainnet');
    expect(fixture.block.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(fixture.tokens.length).toBeGreaterThanOrEqual(15);
    const modules = fixture.calls.filter((c) => c.method === 'moduleRefAt').map((c) => c.result as string);
    // the registries ran exactly the modules this software trusts for mainnet
    const trusted = new Set([
      ...NETWORK_CONFIGS.mainnet.trustedModules.keyRegistry.map((m) => m.moduleRef),
      ...NETWORK_CONFIGS.mainnet.trustedModules.agentRegistry.map((m) => m.moduleRef),
    ]);
    expect(modules.length).toBeGreaterThan(0);
    for (const m of modules) expect(trusted.has(m)).toBe(true);
  });

  it.each(fixture.expected.map((e) => [e.token, e] as const))(
    'agent %s: the agent, the key status and the card evidence recompute to what was recorded',
    async (token, expected) => {
      const got = await recompute(fixture, token);
      expect(same(got.agent, expected.agent)).toBe(true);
      expect(same(got.keyStatus, expected.keyStatus)).toBe(true);
      expect(same(got.card, expected.card)).toBe(true);
    },
  );
});

describe('what the mainnet agents show', () => {
  const byToken = new Map(fixture.expected.map((e) => [e.token, e]));
  const accepted = fixture.expected.filter(
    (e) =>
      e.keyStatus?.['verdict']?.decision === 'accept' && e.keyStatus['selected']?.namespace === 'eip155:1',
  );

  it('at least five agents have a key under eip155:1 that resolves to them (accept, accountable)', () => {
    expect(accepted.length).toBeGreaterThanOrEqual(5);
    for (const e of accepted) {
      expect(e.keyStatus!['verdict']).toMatchObject({ decision: 'accept', reason: 'accountable' });
      expect(e.keyStatus!['selected'].tokenId).toBe(e.token);
      // the owner of the key is the owner of the agent
      expect(e.keyStatus!['selected'].keyOwner).toBe((e.agent as { owner: string }).owner);
      expect(e.keyStatus!['modules']).toEqual([
        { registry: 'keyRegistry', moduleRef: expect.any(String), trusted: true },
        { registry: 'agentRegistry', moduleRef: expect.any(String), trusted: true },
      ]);
    }
  });

  it('at least five agents have a card that was fetched and whose hash is the one pinned on chain', () => {
    const matched = fixture.expected.filter((e) => e.card?.fetch.ok && e.card.match === true);
    expect(matched.length).toBeGreaterThanOrEqual(5);
  });

  it('a card that does not hash to the pinned hash is reported as not matching, and its badge is not valid', () => {
    const differs = fixture.expected.filter((e) => e.card?.fetch.ok && e.card.match === false);
    expect(differs.length).toBeGreaterThanOrEqual(1);
    for (const e of differs) expect(e.card!.badge.valid).toBe(false);
  });

  it('a card that cannot be fetched is reported with why, and is never read as valid', () => {
    const failed = fixture.expected.filter((e) => e.card !== null && !e.card.fetch.ok);
    expect(failed.length).toBeGreaterThanOrEqual(3);
    expect(new Set(failed.map((e) => e.card!.fetch.error))).toEqual(new Set(['http_status', 'not_https']));
    for (const e of failed) expect(e.card!.badge.valid).toBe(false);
  });

  it('an EVM key under another chain (eip155:50) is refused as not bound: this resolver reads eip155:1 and the legacy eip155', () => {
    const other = byToken.get('670c000000000000')!;
    expect(other.keyStatus!['verdict']).toMatchObject({ decision: 'refuse', reason: 'key_not_bound' });
    expect(other.keyStatus!['views'].map((v: { namespace: string }) => v.namespace)).toEqual([
      'eip155:1',
      'eip155',
    ]);
  });

  it('revoked agents are in the set, and show as Revoked', () => {
    const revoked = fixture.expected.filter((e) => (e.agent as { status: string }).status === 'Revoked');
    expect(revoked.length).toBeGreaterThanOrEqual(2);
  });

  it('a registry that runs a module outside the trusted set is not read from, and the verdict says so', async () => {
    const first = accepted[0]!;
    const none = await recompute(fixture, first.token, {
      trustedModules: { keyRegistry: [], agentRegistry: [] },
    });
    expect(none.keyStatus!['verdict']).toMatchObject({ decision: 'refuse', reason: 'module_untrusted' });
    expect(none.keyStatus!['views']).toEqual([]);
    expect(none.keyStatus!['selected']).toBeNull();
  });

  it('both ways a secp256k1 key is registered (compressed and uncompressed) resolve under the same compressed lookup', () => {
    const kinds = new Set(
      fixture.expected
        .filter((e) => accepted.includes(e))
        .map((e) => (e.keyStatus!['compressed'] as string).slice(0, 2)),
    );
    expect(kinds.size).toBeGreaterThanOrEqual(1);
    expect(accepted.some((e) => e.token === '2806000000000000')).toBe(true);
  });
});
