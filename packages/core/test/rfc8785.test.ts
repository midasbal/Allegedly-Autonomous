import { describe, expect, it } from 'vitest';
import { bytesToHex } from '../src/bytes.js';
import { canonicalBytes, canonicalHash, canonicalJson } from '../src/canonical-json.js';
import vectors from './fixtures/rfc8785-vectors.json' with { type: 'json' };

function doubleFromHex(hex: string): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, BigInt('0x' + hex));
  return view.getFloat64(0);
}

describe('RFC 8785 published vectors (extracted from the RFC text)', () => {
  it('records its provenance', () => {
    expect(vectors.source).toContain('RFC 8785');
    expect(vectors.numbers.length).toBe(26);
  });

  describe('Appendix B number serialization', () => {
    for (const row of vectors.numbers) {
      const name = `${row.ieee754} -> ${row.expected ?? 'must be rejected'}`;
      it(name, () => {
        const value = doubleFromHex(row.ieee754);
        if (row.expected === null) {
          expect(() => canonicalJson(value)).toThrow();
        } else {
          expect(canonicalJson(value)).toBe(row.expected);
        }
      });
    }
  });

  it('Sections 3.2.2 to 3.2.4: sample document canonical text and UTF-8 bytes', () => {
    const parsed: unknown = JSON.parse(vectors.sample.inputJson);
    expect(canonicalJson(parsed)).toBe(vectors.sample.expectedCanonical);
    expect(bytesToHex(canonicalBytes(parsed))).toBe(vectors.sample.expectedUtf8Hex);
  });

  it('Section 3.2.3: property names sort by UTF-16 code units', () => {
    const canonical = canonicalJson(JSON.parse(vectors.sorting.inputJson));
    let last = -1;
    for (const value of vectors.sorting.expectedValueOrder) {
      const at = canonical.indexOf(`"${value}"`);
      expect(at).toBeGreaterThan(last);
      last = at;
    }
  });

  it('is deterministic and independent of property insertion order', () => {
    const a = { b: '1', a: { d: '2', c: '3' } };
    const b = { a: { c: '3', d: '2' }, b: '1' };
    expect(canonicalJson(a)).toBe('{"a":{"c":"3","d":"2"},"b":"1"}');
    expect(canonicalHash(a)).toBe(canonicalHash(b));
  });

  it('rejects values RFC 8785 cannot represent', () => {
    expect(() => canonicalJson({ a: undefined })).toThrow();
    expect(() => canonicalJson({ a: 1n })).toThrow();
    expect(() => canonicalJson([Number.NaN])).toThrow();
  });
});
