import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/canonical-json.js';
import {
  BADGE_EXTENSION_URI,
  CARD_LIMITS,
  badgeCaip19,
  badgeShort,
  ccdChainId,
  checkAgentCard,
  contractCaip10,
  decideBadge,
  parseAgentCard,
  parseTokenAddress,
  type CardFetcher,
} from '../src/card.js';
import type { ChainReader } from '../src/chain/reader.js';
import type { RegistryAddresses } from '../src/types.js';
import { FIXTURES_DIR } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';

// The registry reads are RECORDED from the live testnet: a real agent with an agent_uri and a metadata_hash (the same
// fixtures agent-ext.test.ts uses). The served card is CONSTRUCTED here, and the on-chain hash it is compared with is replaced
// in the decoded answer where a test needs a match: the recorded card is on someone else's host and is not served here.
interface AgentFixture {
  registry: RegistryAddresses;
  token: string;
  block: { hash: string; height: string };
  calls: RecordedCall[];
}
const fixture = JSON.parse(
  readFileSync(resolve(FIXTURES_DIR, 'agent-ext/testnet-agent-0.json'), 'utf8'),
) as AgentFixture;
const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const SHORT = badgeShort(fixture.registry, fixture.token);

const enc = (value: unknown): Uint8Array =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

const cardOf = (tokenAddress: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
  name: 'Test Agent',
  description: 'A test agent.',
  version: '1.0.0',
  supportedInterfaces: [
    { url: 'https://agent.example/a2a', protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' },
  ],
  capabilities: {
    streaming: false,
    extensions: [
      {
        uri: BADGE_EXTENSION_URI,
        description: 'badge',
        required: false,
        params: {
          tokenAddress,
          owner: { account: `${ccdChainId(GENESIS)}:3dt3UMPzRASZndjmKpSWgCP2HhmoxZrgs8FDPtZjNHZzj13hhB` },
          contracts: { cis8004: contractCaip10(GENESIS, fixture.registry.agentRegistry) },
        },
      },
    ],
  },
  services: [{ name: 'A2A', endpoint: 'https://agent.example/.well-known/agent-card.json', version: '1.0' }],
  x402Support: true,
  active: true,
  registrations: [],
  ...over,
});
const goodCard = cardOf(badgeCaip19(GENESIS, SHORT));

/** The recorded reader, with the agent's card URI and hash in the decoded agentOf answer replaced, and a blockInfo it lacks. */
function readerWith(
  over: { uri?: string | null; hashHex?: string | null; status?: unknown } = {},
): ChainReader {
  const base = new RecordedChainReader(fixture.calls);
  return {
    genesisHash: () => base.genesisHash(),
    finalizedBlock: () => base.finalizedBlock(),
    blockInfo: (hash) =>
      Promise.resolve({
        hash,
        height: fixture.block.height,
        slotTime: '2026-12-03T00:00:00.000Z',
        finalized: true,
      }),
    moduleRefAt: (c, b) => base.moduleRefAt(c, b),
    encodeParameter: (a) => base.encodeParameter(a),
    invoke: (a) => base.invoke(a),
    decodeReturn: async (a) => {
      const decoded = (await base.decodeReturn(a)) as { Some: Record<string, unknown>[] };
      if (a.entrypoint !== 'agentOf') return decoded;
      const copy = structuredClone(decoded);
      const record = copy.Some[0]!;
      if (over.uri !== undefined)
        record['agent_uri'] = over.uri === null ? { None: [] } : { Some: [over.uri] };
      if (over.hashHex !== undefined)
        record['metadata_hash'] =
          over.hashHex === null
            ? { None: [] }
            : { Some: [(over.hashHex.match(/../g) ?? []).map((h) => String(parseInt(h, 16)))] };
      if (over.status !== undefined) record['status'] = over.status;
      return copy;
    },
  };
}
const served = (bytes: Uint8Array): { fetch: CardFetcher; calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    fetch: (url) => {
      calls.push(url);
      return Promise.resolve({ ok: true, bytes, finalUrl: url, redirects: 0 });
    },
  };
};
const check = (reader: ChainReader, fetchCard: CardFetcher) =>
  checkAgentCard({
    reader,
    registry: fixture.registry,
    genesisHash: GENESIS,
    token: fixture.token,
    fetchCard,
    nowUnix: 1_796_300_000,
  });

describe('the badge string', () => {
  it('is the Base58Check CIS-2 token address, and parses back to the registry and the token', () => {
    expect(SHORT).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
    const parsed = parseTokenAddress(SHORT);
    expect(parsed).toMatchObject({
      ok: true,
      chain: null,
      contract: fixture.registry.agentRegistry,
      tokenId: fixture.token,
      short: SHORT,
    });
  });

  it('has a canonical CAIP-19 form on the network named by the genesis hash, and parses from it', () => {
    expect(badgeCaip19(GENESIS, SHORT)).toBe(`ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:${SHORT}`);
    expect(parseTokenAddress(badgeCaip19(GENESIS, SHORT))).toMatchObject({
      ok: true,
      chain: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
      short: SHORT,
    });
    expect(contractCaip10(GENESIS, { index: '12802', subindex: '0' })).toBe(
      'ccd:4221332d34e1694168c2a0c0b3fd0f27:12802.0',
    );
  });

  it('different tokens give different badges, and a malformed token id is refused', () => {
    expect(badgeShort(fixture.registry, '0100000000000000')).not.toBe(SHORT);
    expect(() => badgeShort(fixture.registry, 'xyz')).toThrow();
    expect(() => badgeShort(fixture.registry, '0000000000000000'.toUpperCase().replace('0', 'A'))).toThrow();
  });

  it.each([
    '',
    'ccd:123/cis-2:abc',
    'not base58 !',
    '0OIl',
    `ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:`,
    'x'.repeat(200),
    'Mf22soLh1NuZYFgBK8iSs ',
    '11111',
  ])('refuses %j without throwing', (text) => {
    expect(parseTokenAddress(text).ok).toBe(false);
  });
});

describe('parsing a served card, as untrusted input', () => {
  it('reads the fields it knows and the badge extension', () => {
    const parsed = parseAgentCard(enc(goodCard));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.issues).toEqual([]);
    expect(parsed.fields).toMatchObject({
      name: 'Test Agent',
      description: 'A test agent.',
      version: '1.0.0',
      x402Support: true,
      active: true,
      services: [
        { name: 'A2A', endpoint: 'https://agent.example/.well-known/agent-card.json', version: '1.0' },
      ],
      interfaces: ['https://agent.example/a2a'],
      registrations: [],
      badge: {
        form: 'extension',
        tokenAddress: badgeCaip19(GENESIS, SHORT),
        cis8004: 'ccd:4221332d34e1694168c2a0c0b3fd0f27:12802.0',
      },
    });
  });

  it.each([
    ['empty', ''],
    ['not JSON', '{nope'],
    ['an array', '[1,2]'],
    ['a string', '"x"'],
    ['null', 'null'],
    ['a number', '5'],
  ])('refuses a card that is %s', (_n, text) => {
    expect(parseAgentCard(enc(text)).ok).toBe(false);
  });

  it('refuses bytes that are not UTF-8, a card over the size cap, and one nested too deep', () => {
    expect(parseAgentCard(Uint8Array.from([0x7b, 0xff, 0xfe, 0x7d])).ok).toBe(false);
    expect(parseAgentCard(new Uint8Array(CARD_LIMITS.maxBytes + 1)).ok).toBe(false);
    let deep: unknown = 'x';
    for (let i = 0; i < 40; i++) deep = { a: deep };
    const parsed = parseAgentCard(enc({ name: 'n', nested: deep }));
    expect(parsed.ok).toBe(false);
  });

  it('reports a wrong type or length as an issue and reads no value for it, instead of repairing it', () => {
    const parsed = parseAgentCard(
      enc({
        name: 5,
        description: 'd'.repeat(2049),
        version: ['1'],
        x402Support: 'yes',
        active: 1,
        services: 'none',
        skills: [{ id: 3 }],
        registrations: [{ agentId: -1, agentRegistry: 'r' }],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.fields).toMatchObject({
      name: null,
      description: null,
      version: null,
      x402Support: null,
      active: null,
      services: [],
      skills: [],
      registrations: [],
    });
    expect(parsed.issues.join(' | ')).toContain('name is not a string');
    expect(parsed.issues.join(' | ')).toContain('description is longer than 2048');
    expect(parsed.issues.join(' | ')).toContain('services is not an array');
    expect(parsed.issues.length).toBeGreaterThanOrEqual(7);
  });

  it('drops a string with control, invisible or bidirectional characters', () => {
    for (const bad of ['a\nb', 'a\u0000b', 'a‮b', 'a​b', 'a b', 'a\u0085b', 'a﻿b']) {
      const parsed = parseAgentCard(enc({ name: bad }));
      expect(parsed.ok && parsed.fields.name).toBeNull();
    }
    expect((parseAgentCard(enc({ name: 'Zoë 名前' })) as { fields: { name: string } }).fields.name).toBe(
      'Zoë 名前',
    );
  });

  it('caps every list and says so', () => {
    const parsed = parseAgentCard(
      enc({
        services: Array.from({ length: 100 }, (_v, i) => ({ name: `s${i}`, endpoint: `https://e/${i}` })),
      }),
    );
    expect(parsed.ok && parsed.fields.services.length).toBe(32);
    expect(parsed.ok && parsed.issues.join(' ')).toContain('more than 32 entries');
  });

  it('does not let a hostile card reach the prototype or surprise the caller', () => {
    const hostile =
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"name":"x","capabilities":{"__proto__":{"extensions":[]}}}';
    const parsed = parseAgentCard(enc(hostile));
    expect(parsed.ok).toBe(true);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.keys((parsed as { fields: object }).fields).sort()).toEqual(
      [
        'name',
        'description',
        'version',
        'x402Support',
        'active',
        'services',
        'interfaces',
        'skills',
        'registrations',
        'badge',
      ].sort(),
    );
  });

  it('reads the legacy top-level badge, and the first of two extension entries', () => {
    const legacy = parseAgentCard(
      enc({ name: 'x', concordium: { tokenAddress: badgeCaip19(GENESIS, SHORT) } }),
    );
    expect(legacy.ok && legacy.fields.badge).toMatchObject({
      form: 'legacy',
      tokenAddress: badgeCaip19(GENESIS, SHORT),
    });
    const twice = cardOf('A');
    (twice['capabilities'] as { extensions: unknown[] }).extensions.push({
      uri: BADGE_EXTENSION_URI,
      params: { tokenAddress: 'B' },
    });
    const parsed = parseAgentCard(enc(twice));
    expect(parsed.ok && parsed.fields.badge?.tokenAddress).toBe('A');
    expect(parsed.ok && parsed.issues.join(' ')).toContain('more than once');
  });

  it('never throws on any text', () => {
    for (const text of [
      '\u0000',
      '{"a":',
      '{"__proto__":1}',
      '[]',
      '{"capabilities":{"extensions":[null,1,"x",{"uri":5}]}}',
      '{"services":[null,{"name":1}]}',
    ]) {
      expect(() => parseAgentCard(enc(text))).not.toThrow();
    }
  });
});

describe('the badge decision', () => {
  const fields = (tokenAddress: string | null, form: 'extension' | 'legacy' = 'extension') =>
    ({ badge: { form, tokenAddress, ownerAccount: null, cis8004: null } }) as never;
  const decide = (over: Partial<Parameters<typeof decideBadge>[0]> = {}) =>
    decideBadge({
      record: { status: 'Active' },
      match: true,
      card: fields(badgeCaip19(GENESIS, SHORT)),
      expectedShort: SHORT,
      expectedChain: ccdChainId(GENESIS),
      ...over,
    });

  it('is valid only when the agent is Active, the hash matches and the card names this token', () => {
    expect(decide()).toMatchObject({
      valid: true,
      active: true,
      hashMatch: true,
      namesThisToken: true,
      form: 'extension',
      issues: [],
    });
    expect(decide({ card: fields(SHORT) }).valid).toBe(true);
  });

  it.each([
    ['revoked', { record: { status: 'Revoked' } }, 'not Active'],
    ['a hash mismatch', { match: false }, 'does not hash'],
    ['no hash to compare', { match: null }, 'no card to compare'],
    [
      'another token',
      { card: fields(badgeCaip19(GENESIS, badgeShort(fixture.registry, '0100000000000000'))) },
      'another token',
    ],
    [
      'another network',
      { card: fields(`ccd:9dd9ca4d19e9393877d2c44b70f89acb/cis-2:${SHORT}`) },
      'another network',
    ],
    ['no badge', { card: { badge: null } as never }, 'no Concordium badge'],
    ['no token address', { card: fields(null) }, 'does not name a token'],
    ['a token address that is not one', { card: fields('nonsense!') }, 'not valid'],
    ['no card at all', { card: null }, 'could not be read'],
  ] as const)('is not valid for %s, and says why', (_name, over, why) => {
    const result = decide(over as never);
    expect(result.valid).toBe(false);
    expect(result.issues.join(' | ')).toContain(why);
  });

  it('accepts the legacy form as naming the token, but says it is legacy', () => {
    const result = decide({ card: fields(badgeCaip19(GENESIS, SHORT), 'legacy') });
    expect(result.namesThisToken).toBe(true);
    expect(result.form).toBe('legacy');
    expect(result.issues.join(' ')).toContain('legacy');
  });
});

describe('checking the card of a real recorded agent', () => {
  it('is valid when the served card hashes to the pinned hash and names this token, and it is labelled as evidence', async () => {
    const bytes = enc(goodCard);
    const s = served(bytes);
    const evidence = await check(readerWith({ hashHex: sha256Hex(bytes) }), s.fetch);
    expect(evidence).toMatchObject({
      kind: 'agent-card-evidence',
      reproducible: false,
      token: fixture.token,
      badgeString: { short: SHORT, caip19: badgeCaip19(GENESIS, SHORT) },
      block: { hash: fixture.block.hash },
      agentStatus: 'Active',
      servedSha256: sha256Hex(bytes),
      metadataHash: sha256Hex(bytes),
      match: true,
      fetchedAtUnix: 1_796_300_000,
      fetch: { ok: true, bytes: bytes.length, redirects: 0 },
      badge: { valid: true, hashMatch: true, namesThisToken: true, form: 'extension' },
    });
    expect(evidence.notice).toContain('not reproducible');
    expect(evidence.notice).toContain('never an input to a payment verdict');
    expect(evidence.notice).toContain('does not say that anyone has been identity-verified');
    expect(evidence.card?.name).toBe('Test Agent');
    // it fetched the URI the chain holds, and only that
    expect(s.calls).toEqual([evidence.agentUri]);
  });

  it('is a plain JSON value, so it can be stored or printed', async () => {
    const bytes = enc(goodCard);
    const evidence = await check(readerWith({ hashHex: sha256Hex(bytes) }), served(bytes).fetch);
    expect(JSON.parse(JSON.stringify(evidence))).toEqual(evidence);
  });

  it('hashes the raw served bytes: a card with the same content but other whitespace is a mismatch', async () => {
    const compact = enc(goodCard);
    const pretty = enc(JSON.stringify(goodCard, null, 2));
    const evidence = await check(readerWith({ hashHex: sha256Hex(compact) }), served(pretty).fetch);
    expect(evidence.match).toBe(false);
    expect(evidence.servedSha256).toBe(sha256Hex(pretty));
    expect(evidence.badge.valid).toBe(false);
    expect(evidence.badge.hashMatch).toBe(false);
    // the card is still read and reported, because the hash is what decides the badge
    expect(evidence.card?.name).toBe('Test Agent');
  });

  it('is not valid when the card names another token, even with a matching hash', async () => {
    const other = enc(cardOf(badgeCaip19(GENESIS, badgeShort(fixture.registry, '0100000000000000'))));
    const evidence = await check(readerWith({ hashHex: sha256Hex(other) }), served(other).fetch);
    expect(evidence).toMatchObject({
      match: true,
      badge: { valid: false, hashMatch: true, namesThisToken: false },
    });
    expect(evidence.badge.issues.join(' ')).toContain('another token');
  });

  it('is not valid for a revoked agent, whatever the card says', async () => {
    const bytes = enc(goodCard);
    const evidence = await check(
      readerWith({ hashHex: sha256Hex(bytes), status: { Revoked: [] } }),
      served(bytes).fetch,
    );
    expect(evidence.agentStatus).toBe('Revoked');
    expect(evidence.badge).toMatchObject({ valid: false, active: false });
  });

  it('fetches nothing when the agent has no agent_uri, and has no match', async () => {
    const s = served(enc(goodCard));
    const evidence = await check(readerWith({ uri: null, hashHex: null }), s.fetch);
    expect(s.calls).toEqual([]);
    expect(evidence).toMatchObject({
      agentUri: null,
      servedSha256: null,
      match: null,
      badge: { valid: false },
      card: null,
    });
  });

  it('has no match when the agent has a URI but no pinned hash', async () => {
    const bytes = enc(goodCard);
    const evidence = await check(readerWith({ hashHex: null }), served(bytes).fetch);
    expect(evidence).toMatchObject({
      servedSha256: sha256Hex(bytes),
      match: null,
      badge: { valid: false, hashMatch: null },
    });
  });

  it('records a failed fetch with its reason, and is not valid', async () => {
    const evidence = await check(readerWith(), () =>
      Promise.resolve({
        ok: false,
        error: 'blocked_address',
        detail: 'the host resolves to an address that is not public',
      }),
    );
    expect(evidence).toMatchObject({
      servedSha256: null,
      match: null,
      card: null,
      fetch: { ok: false, error: 'blocked_address' },
      badge: { valid: false },
    });
  });

  it('reads a card that is not valid JSON as evidence with no fields, and the hash comparison still happens', async () => {
    const junk = enc('this is not json');
    const evidence = await check(readerWith({ hashHex: sha256Hex(junk) }), served(junk).fetch);
    expect(evidence).toMatchObject({ match: true, card: null, badge: { valid: false } });
    expect(evidence.cardIssues).toEqual(['the card is not valid JSON']);
  });

  it('refuses a block that is not finalized', async () => {
    const reader = readerWith();
    const unfinalized: ChainReader = {
      ...reader,
      blockInfo: (hash) => Promise.resolve({ hash, height: '1', slotTime: 'x', finalized: false }),
    };
    await expect(
      checkAgentCard({
        reader: unfinalized,
        registry: fixture.registry,
        genesisHash: GENESIS,
        token: fixture.token,
        blockHash: fixture.block.hash,
        fetchCard: served(enc(goodCard)).fetch,
      }),
    ).rejects.toThrow('finalized');
  });

  it('reports an agent that does not exist', async () => {
    const base = new RecordedChainReader(fixture.calls);
    const none: ChainReader = {
      ...readerWith(),
      decodeReturn: (a) =>
        a.entrypoint === 'agentOf' ? Promise.resolve({ None: [] }) : base.decodeReturn(a),
    };
    const evidence = await check(none, served(enc(goodCard)).fetch);
    expect(evidence).toMatchObject({ agentStatus: null, badge: { valid: false } });
    expect(evidence.badge.issues).toEqual(['no agent exists for this token']);
  });
});
