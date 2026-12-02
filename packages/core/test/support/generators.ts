// Test support: generators shared by the property tests and the differential test. Nothing here is product code.
import fc from 'fast-check';
import type { NamespaceView } from '../../src/decide-v2.js';
import type { AgentRecordExt, KeyRecord } from '../../src/registry.js';

// Three owners, so that views often share an owner and often do not.
export const OWNERS = [
  '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann',
  '3tYL6gbwkyr5D3DhLuJKgxXTFqnjf7NrbEFtw9o1r3qhjV8gZ8',
  '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR',
];
export const NAMESPACES = ['eip155:84532', 'eip155', 'eip155:1', 'eip155:8453', 'eip155:10', 'eip155:137'];

export const owner = fc.constantFrom(...OWNERS);
export const status = fc.constantFrom<'Active' | 'Revoked'>('Active', 'Revoked');
const key: fc.Arbitrary<KeyRecord | null> = fc.option(fc.record({ owner, status }), { nil: null, freq: 4 });
const agentFor = (index: number): fc.Arbitrary<AgentRecordExt | null> =>
  fc.option(
    fc.record({
      tokenId: fc.constant(`${(index + 1).toString(16).padStart(2, '0')}06000000000000`),
      owner,
      status,
      agentWallet: fc.option(owner, { nil: null }),
      hasExternalReference: fc.constant(true),
      revocationReason: fc.constant(null),
      revokedAt: fc.constant(null),
      agentUri: fc.constant(null),
      metadataHash: fc.constant(null),
    }),
    { nil: null, freq: 4 },
  );

/** 1 to 6 distinct namespaces in a random order, each with a random key record and a random agent. */
export const views: fc.Arbitrary<NamespaceView[]> = fc
  .shuffledSubarray(NAMESPACES, { minLength: 1, maxLength: 6 })
  .chain((namespaces) =>
    fc.tuple(
      ...namespaces.map((namespace, i) =>
        fc.record({ namespace: fc.constant(namespace), key, agent: agentFor(i) }),
      ),
    ),
  )
  .map((list) => list as NamespaceView[]);

/**
 * Code units for strings, biased towards the places where implementations disagree: the surrogate range (lone ones
 * included), the top of the Basic Multilingual Plane (U+E000 to U+FFFF, which sorts after an astral character in UTF-16
 * but before it by code point), controls, quotes and backslashes.
 */
const unit = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: 0x20, max: 0x7e }) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: 0x1f }) },
  { weight: 1, arbitrary: fc.constantFrom(0x22, 0x5c, 0x2f, 0x7f, 0x2028, 0x2029, 0xfeff) },
  { weight: 2, arbitrary: fc.integer({ min: 0xe000, max: 0xffff }) },
  { weight: 2, arbitrary: fc.integer({ min: 0xa0, max: 0xd7ff }) },
  { weight: 3, arbitrary: fc.integer({ min: 0xd800, max: 0xdfff }) },
);
/** A string of mixed code units: well-formed pairs, astral characters and lone surrogates all occur. */
export const nastyString: fc.Arbitrary<string> = fc.oneof(
  fc.array(unit, { maxLength: 8 }).map((u) => String.fromCharCode(...u)),
  fc
    .array(fc.integer({ min: 0x10000, max: 0x10ffff }), { maxLength: 4 })
    .map((cp) => String.fromCodePoint(...cp)),
  fc.string({ maxLength: 12 }),
);
/** The same, without lone surrogates: what a receipt can really hold. */
export const wellFormedString: fc.Arbitrary<string> = nastyString.filter(
  (s) => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s),
);
