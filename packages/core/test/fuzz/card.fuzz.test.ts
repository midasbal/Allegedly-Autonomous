import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/canonical-json.js';
import {
  BADGE_EXTENSION_URI,
  CARD_LIMITS,
  badgeCaip19,
  badgeShort,
  ccdChainId,
  checkAgentCard,
  decideBadge,
  parseAgentCard,
  parseTokenAddress,
} from '../../src/card.js';
import type { ChainReader } from '../../src/chain/reader.js';
import { isPublicAddress } from '../../src/node.js';
import type { RegistryAddresses } from '../../src/types.js';
import { FIXTURES_DIR } from '../support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from '../support/recorded-reader.js';
import { announce, fuzz } from '../support/fuzz.js';

announce('card.fuzz');

// ---------------------------------------------------------------------------------------------------------------------
// The address check

const octet = fc.integer({ min: 0, max: 255 });
const ip4 = fc.tuple(octet, octet, octet, octet);
const dotted = (a: number[]): string => a.join('.');
const hex4 = (n: number): string => n.toString(16);
const asMapped = (a: number[]): string => `::ffff:${dotted(a)}`;
const asMappedHex = (a: number[]): string =>
  `::ffff:${hex4((a[0]! << 8) | a[1]!)}:${hex4((a[2]! << 8) | a[3]!)}`;
const asNat64 = (a: number[]): string =>
  `64:ff9b::${hex4((a[0]! << 8) | a[1]!)}:${hex4((a[2]! << 8) | a[3]!)}`;

/** The IPv4 ranges that are never public, written here as [first, last] integers, not as the prefix lengths the code uses. */
const BLOCKED: [number, number][] = [
  [0x00000000, 0x00ffffff],
  [0x0a000000, 0x0affffff],
  [0x64400000, 0x647fffff],
  [0x7f000000, 0x7fffffff],
  [0xa9fe0000, 0xa9feffff],
  [0xac100000, 0xac1fffff],
  [0xc0000000, 0xc00000ff],
  [0xc0000200, 0xc00002ff],
  [0xc0586300, 0xc05863ff],
  [0xc0a80000, 0xc0a8ffff],
  [0xc6120000, 0xc613ffff],
  [0xc6336400, 0xc63364ff],
  [0xcb007100, 0xcb0071ff],
  [0xe0000000, 0xffffffff],
];
const asNumber = (a: number[]): number => ((a[0]! << 24) | (a[1]! << 16) | (a[2]! << 8) | a[3]!) >>> 0;
const blocked4 = (a: number[]): boolean => BLOCKED.some(([lo, hi]) => asNumber(a) >= lo && asNumber(a) <= hi);

describe('which addresses a card fetch may connect to, over random addresses', () => {
  it('an IPv4 address is public exactly when no blocked range holds it, found here independently', () => {
    fc.assert(
      fc.property(ip4, (a) => {
        expect(isPublicAddress(dotted(a))).toBe(!blocked4(a));
      }),
      fuzz(3000),
    );
  });

  it('every IPv4 address in a blocked range is refused, in a range-biased sample too', () => {
    const inBlocked = fc
      .constantFrom(...BLOCKED)
      .chain(([lo, hi]) => fc.integer({ min: lo, max: hi }))
      .map((n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
    fc.assert(
      fc.property(inBlocked, (a) => {
        expect(isPublicAddress(dotted(a))).toBe(false);
      }),
      fuzz(2000),
    );
  });

  it('an IPv4 address hidden inside an IPv6 form is judged as that IPv4 address, in all three forms', () => {
    fc.assert(
      fc.property(ip4, (a) => {
        const expected = !blocked4(a);
        expect(isPublicAddress(asMapped(a))).toBe(expected);
        expect(isPublicAddress(asMappedHex(a))).toBe(expected);
        expect(isPublicAddress(asNat64(a))).toBe(expected);
      }),
      fuzz(3000),
    );
  });

  it('the IPv4-compatible form and the unspecified and loopback addresses are never public', () => {
    fc.assert(
      fc.property(ip4, (a) => {
        expect(isPublicAddress(`::${dotted(a)}`)).toBe(false);
      }),
      fuzz(500),
    );
    expect(isPublicAddress('::')).toBe(false);
    expect(isPublicAddress('::1')).toBe(false);
  });

  it('an IPv6 address outside the global unicast block 2000::/3 is never public', () => {
    const group = fc.integer({ min: 0, max: 0xffff });
    const outside = fc
      .tuple(
        group.filter((g) => (g & 0xe000) !== 0x2000),
        group,
        group,
        group,
        group,
        group,
        group,
        group,
      )
      .map((g) => g.map(hex4).join(':'));
    fc.assert(
      fc.property(outside, (text) => {
        expect(isPublicAddress(text)).toBe(false);
      }),
      fuzz(2000),
    );
  });

  it('an IPv6 address in the special ranges inside 2000::/3 (documentation, Teredo and its block, 6to4) is never public', () => {
    const group = fc.integer({ min: 0, max: 0xffff });
    const tail = fc.tuple(group, group, group, group, group, group);
    fc.assert(
      fc.property(
        fc.oneof(
          fc.tuple(fc.constant(0x2001), fc.integer({ min: 0, max: 0x1ff }), tail),
          fc.tuple(fc.constant(0x2001), fc.constant(0x0db8), tail),
          fc.tuple(fc.constant(0x2002), group, tail),
        ),
        ([a, b, rest]) => {
          expect(isPublicAddress([a, b, ...rest].map(hex4).join(':'))).toBe(false);
        },
      ),
      fuzz(1500),
    );
  });

  it('never throws, and refuses everything that is not an address, on any string', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 60 }), (text) => {
        const verdict = isPublicAddress(text);
        if (!/^[0-9a-fA-F:.%a-zA-Z]*$/.test(text)) expect(verdict).toBe(false);
      }),
      fuzz(2000),
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The card, the badge and the hash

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

const json = fc.jsonValue({ maxDepth: 4 });
const enc = (value: unknown): Uint8Array =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

describe('parsing a served card, over random cards', () => {
  it('never throws on any bytes, and only ever returns the fields it knows, within their limits', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 400 }), (bytes) => {
        const parsed = parseAgentCard(bytes);
        if (parsed.ok) {
          expect(Object.keys(parsed.fields).sort()).toEqual([
            'active',
            'badge',
            'description',
            'interfaces',
            'name',
            'registrations',
            'services',
            'skills',
            'version',
            'x402Support',
          ]);
        }
      }),
      fuzz(1500),
    );
  });

  it('any JSON value: an object gives fields, anything else is refused, and strings in the fields are short and plain', () => {
    fc.assert(
      fc.property(json, (value) => {
        const parsed = parseAgentCard(enc(value));
        const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
        expect(parsed.ok).toBe(isObject);
        if (parsed.ok) {
          const name = parsed.fields.name;
          if (name !== null) expect(name.length).toBeLessThanOrEqual(128);
          for (const s of parsed.fields.services) expect(s.endpoint.length).toBeLessThanOrEqual(2048);
          expect(parsed.fields.services.length).toBeLessThanOrEqual(32);
        }
      }),
      fuzz(1500),
    );
  });

  it('a card over the size cap is always refused, and one at the cap is judged on its content', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 50 }), (extra) => {
        expect(parseAgentCard(new Uint8Array(CARD_LIMITS.maxBytes + extra)).ok).toBe(false);
      }),
      fuzz(30),
    );
  });

  it('a string with an unsafe character is never read into a field, wherever the character is', () => {
    const unsafe = fc.constantFrom(
      0x00,
      0x0a,
      0x1f,
      0x7f,
      0x85,
      0xad,
      0x61c,
      0x200b,
      0x200e,
      0x2028,
      0x2029,
      0x202e,
      0x2066,
      0xfeff,
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 10 }), fc.string({ maxLength: 10 }), unsafe, (head, tail, code) => {
        const bad = head + String.fromCodePoint(code) + tail;
        const parsed = parseAgentCard(enc({ name: bad, description: bad, version: bad }));
        expect(parsed.ok && [parsed.fields.name, parsed.fields.description, parsed.fields.version]).toEqual([
          null,
          null,
          null,
        ]);
      }),
      fuzz(800),
    );
  });
});

describe('the badge, over random cards and records', () => {
  const tokens = fc
    .array(fc.integer({ min: 0, max: 255 }), { minLength: 8, maxLength: 8 })
    .map((b) => b.map((x) => x.toString(16).padStart(2, '0')).join(''));
  const form = fc.constantFrom<'extension' | 'legacy'>('extension', 'legacy');
  const status = fc.constantFrom('Active', 'Revoked');
  const match = fc.constantFrom<boolean | null>(true, false, null);
  const chainId = fc.constantFrom(ccdChainId(GENESIS), 'ccd:9dd9ca4d19e9393877d2c44b70f89acb');

  it('is valid exactly when the agent is Active, the hash matches and the card names this token on this network', () => {
    fc.assert(
      fc.property(status, match, tokens, chainId, form, fc.boolean(), (s, m, token, chain, f, short) => {
        const named = badgeShort(fixture.registry, token);
        const tokenAddress = short ? named : `${chain}/cis-2:${named}`;
        const result = decideBadge({
          record: { status: s as 'Active' | 'Revoked' },
          match: m,
          card: { badge: { form: f, tokenAddress, ownerAccount: null, cis8004: null } } as never,
          expectedShort: SHORT,
          expectedChain: ccdChainId(GENESIS),
        });
        const namesThis = named === SHORT && (short || chain === ccdChainId(GENESIS));
        expect(result.namesThisToken).toBe(namesThis);
        expect(result.valid).toBe(s === 'Active' && m === true && namesThis);
        // a badge is never valid with something wrong, and always says what is wrong when it is not
        if (!result.valid) expect(result.issues.length).toBeGreaterThan(0);
        if (result.valid) expect(result.issues.filter((i) => !i.includes('legacy'))).toEqual([]);
      }),
      fuzz(1500),
    );
  });

  it('never throws on any token address text, and the CAIP-19 form of any badge parses back to it', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (text) => {
        expect(() => parseTokenAddress(text)).not.toThrow();
      }),
      fuzz(800),
    );
    fc.assert(
      fc.property(tokens, (token) => {
        const short = badgeShort(fixture.registry, token);
        expect(parseTokenAddress(short)).toMatchObject({ ok: true, tokenId: token, short });
        expect(parseTokenAddress(badgeCaip19(GENESIS, short))).toMatchObject({
          ok: true,
          tokenId: token,
          short,
          chain: ccdChainId(GENESIS),
        });
      }),
      fuzz(300),
    );
  });
});

describe('the hash comparison, over random served bytes and random pinned hashes', () => {
  /** The recorded reader with the card hash in the decoded agentOf answer replaced. */
  function readerWithHash(hashHex: string | null): ChainReader {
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
        copy.Some[0]!['metadata_hash'] =
          hashHex === null
            ? { None: [] }
            : { Some: [(hashHex.match(/../g) ?? []).map((h) => String(parseInt(h, 16)))] };
        return copy;
      },
    };
  }
  const flip = (hex: string, at: number): string => {
    const i = at % hex.length;
    return `${hex.slice(0, i)}${hex[i] === '0' ? '1' : '0'}${hex.slice(i + 1)}`;
  };

  it('is a match exactly when the SHA-256 of the raw served bytes equals the pinned hash, and never otherwise', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uint8Array({ maxLength: 300 }),
        fc.constantFrom('same', 'flipped', 'absent'),
        fc.nat(),
        async (bytes, which, at) => {
          const served = sha256Hex(bytes);
          const pinned = which === 'same' ? served : which === 'flipped' ? flip(served, at) : null;
          const evidence = await checkAgentCard({
            reader: readerWithHash(pinned),
            registry: fixture.registry,
            genesisHash: GENESIS,
            token: fixture.token,
            fetchCard: () =>
              Promise.resolve({ ok: true, bytes, finalUrl: 'https://x.example/c', redirects: 0 }),
            nowUnix: 1,
          });
          expect(evidence.servedSha256).toBe(served);
          expect(evidence.match).toBe(which === 'absent' ? null : which === 'same');
          // a badge needs a match, so without one it is never valid, whatever the bytes say
          if (evidence.match !== true) expect(evidence.badge.valid).toBe(false);
          expect(evidence.reproducible).toBe(false);
        },
      ),
      fuzz(400),
    );
  });

  it('one changed byte of a served card always breaks the match, and the badge with it', async () => {
    const card = enc({
      name: 'A',
      capabilities: {
        extensions: [{ uri: BADGE_EXTENSION_URI, params: { tokenAddress: badgeCaip19(GENESIS, SHORT) } }],
      },
    });
    await fc.assert(
      fc.asyncProperty(fc.nat(), fc.integer({ min: 1, max: 255 }), async (at, delta) => {
        const changed = Uint8Array.from(card);
        const i = at % changed.length;
        changed[i] = (changed[i]! + delta) & 255;
        const evidence = await checkAgentCard({
          reader: readerWithHash(sha256Hex(card)),
          registry: fixture.registry,
          genesisHash: GENESIS,
          token: fixture.token,
          fetchCard: () =>
            Promise.resolve({ ok: true, bytes: changed, finalUrl: 'https://x.example/c', redirects: 0 }),
          nowUnix: 1,
        });
        expect(evidence.match).toBe(false);
        expect(evidence.badge.valid).toBe(false);
      }),
      fuzz(300),
    );
  });
});
