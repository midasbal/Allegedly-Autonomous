import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalBytes, canonicalHash, canonicalJson } from '../../src/canonical-json.js';
import { announce, fuzz } from '../support/fuzz.js';

announce('canonical.fuzz');

/**
 * Strings of any UTF-16 code units, lone and paired surrogates included. fast-check's own "binary" unit never makes a
 * lone surrogate, so the code units are built here, biased towards the surrogate range.
 */
const anyUnits = fc
  .array(
    fc.oneof(
      { weight: 3, arbitrary: fc.integer({ min: 0xd800, max: 0xdfff }) },
      { weight: 5, arbitrary: fc.integer({ min: 0, max: 0x7f }) },
      { weight: 2, arbitrary: fc.integer({ min: 0, max: 0xffff }) },
    ),
    { maxLength: 12 },
  )
  .map((units) => String.fromCharCode(...units));
/** Strings of well-formed Unicode: no lone surrogates. */
const wellFormed = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 24 }),
  fc.string({ unit: 'binary-ascii', maxLength: 24 }),
  fc.constantFrom('', '\u0000', '\u001f', '"', '\\', '/', ' ', ' ', 'é', 'é', '\u{1F600}', '\u{10FFFF}', '�'),
);

const jsonOf = (leaf: fc.Arbitrary<string>): fc.Arbitrary<unknown> =>
  fc.letrec((tie) => ({
    value: fc.oneof(
      { depthSize: 'small', maxDepth: 4 },
      fc.constant(null),
      fc.boolean(),
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.integer(),
      leaf,
      fc.array(tie('value'), { maxLength: 5 }),
      fc.dictionary(leaf, tie('value'), { maxKeys: 5 }),
    ),
  })).value;

/** The same value with every object's keys in another order (a seeded rotation, then reversed on odd salts). */
function reorder(value: unknown, salt: number): unknown {
  if (Array.isArray(value)) return value.map((v) => reorder(v, salt));
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    const rotated = [...keys.slice(salt % (keys.length || 1)), ...keys.slice(0, salt % (keys.length || 1))];
    const ordered = salt % 2 === 0 ? rotated : rotated.reverse();
    return Object.fromEntries(ordered.map((k) => [k, reorder((value as Record<string, unknown>)[k], salt)]));
  }
  return value;
}

/** JSON.parse turns -0 into -0 only for the text "-0", and canonical JSON writes 0: compare without that difference. */
const normalizeZero = (value: unknown): unknown => {
  if (typeof value === 'number') return Object.is(value, -0) ? 0 : value;
  if (Array.isArray(value)) return value.map(normalizeZero);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalizeZero(v)]));
  return value;
};

/** A high surrogate not followed by a low one, or a low surrogate not preceded by a high one. */
const hasLoneSurrogate = (text: string): boolean =>
  /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);
const containsLone = (value: unknown): boolean => {
  if (typeof value === 'string') return hasLoneSurrogate(value);
  if (Array.isArray(value)) return value.some(containsLone);
  if (value !== null && typeof value === 'object')
    return Object.entries(value).some(([k, v]) => hasLoneSurrogate(k) || containsLone(v));
  return false;
};

describe('canonical JSON (RFC 8785)', () => {
  it('is stable under key reordering', () => {
    fc.assert(
      fc.property(jsonOf(wellFormed), fc.nat(), (value, salt) => {
        expect(canonicalJson(reorder(value, salt))).toBe(canonicalJson(value));
        expect(canonicalHash(reorder(value, salt))).toBe(canonicalHash(value));
      }),
      fuzz(500),
    );
  });

  it('writes valid JSON that parses back to the same value, and is idempotent', () => {
    fc.assert(
      fc.property(jsonOf(wellFormed), (value) => {
        const text = canonicalJson(value);
        const back = JSON.parse(text) as unknown;
        expect(back).toEqual(normalizeZero(value));
        expect(canonicalJson(back)).toBe(text);
      }),
      fuzz(500),
    );
  });

  it('sorts property names by UTF-16 code units, as the RFC says, whatever the characters are', () => {
    fc.assert(
      fc.property(fc.dictionary(wellFormed, fc.constant(1), { maxKeys: 8 }), (value) => {
        // JavaScript's default sort compares UTF-16 code units, which is the order RFC 8785 asks for. The expected text
        // is built by hand, because a parsed object would list integer-like names first whatever the text says.
        const sorted = [...Object.keys(value)].sort();
        expect(canonicalJson(value)).toBe(`{${sorted.map((k) => `${JSON.stringify(k)}:1`).join(',')}}`);
      }),
      fuzz(300),
    );
  });

  it('writes numbers the way ECMAScript does, and -0 as 0', () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (n) => {
        expect(canonicalJson(n)).toBe(Object.is(n, -0) ? '0' : JSON.stringify(n));
      }),
      fuzz(500),
    );
  });

  it('keeps unicode, control characters and escapes: the bytes are the UTF-8 of the text', () => {
    fc.assert(
      fc.property(wellFormed, (s) => {
        const text = canonicalJson(s);
        expect(JSON.parse(text)).toBe(s);
        expect(new TextDecoder('utf-8', { fatal: true }).decode(canonicalBytes(s))).toBe(text);
        // RFC 8785: only the escapes JSON requires, and the short forms for the control characters that have one
        expect(text).not.toMatch(/\\u00(?:08|09|0a|0c|0d)/);
      }),
      fuzz(300),
    );
  });

  it('a lone surrogate is rejected the same way everywhere, in a value, in a property name and nested', () => {
    let withLone = 0;
    fc.assert(
      fc.property(jsonOf(anyUnits), (value) => {
        if (!containsLone(value)) return;
        withLone++;
        // I-JSON (RFC 7493, which RFC 8785 requires) forbids lone surrogates: no id may be defined for such a body
        expect(() => canonicalJson(value)).toThrow(/surrogate/);
        expect(() => canonicalBytes(value)).toThrow(/surrogate/);
        expect(() => canonicalHash(value)).toThrow(/surrogate/);
      }),
      fuzz(600),
    );
    // the property must have been exercised, not passed by never meeting a lone surrogate
    expect(withLone).toBeGreaterThan(20);
  });

  it('accepts a well-formed pair (an astral character) in values and in names', () => {
    expect(canonicalJson({ '\u{1F600}': '\u{10FFFF}' })).toBe('{"\u{1F600}":"\u{10FFFF}"}');
    expect(() => canonicalJson('\ud83d')).toThrow(/surrogate/);
    expect(() => canonicalJson('\ude00')).toThrow(/surrogate/);
    expect(() => canonicalJson({ '\ud83d': 1 })).toThrow(/surrogate/);
  });

  it('refuses the values RFC 8785 cannot hold, always with an Error', () => {
    for (const bad of [NaN, Infinity, -Infinity, undefined, 1n, () => 1, Symbol('x')])
      expect(() => canonicalJson(bad)).toThrow(Error);
    expect(() => canonicalJson({ a: undefined })).toThrow(Error);
  });
});
