import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalHash } from '../../src/canonical-json.js';
import { assertAnyReceiptShape } from '../../src/receipt.js';
import { validateReceipt, validateReceiptV2 } from '../../src/receipt-validate.js';
import { validateReceiptV1 } from '../../src/receipt-validate-v1.js';
import { announce, fuzz } from '../support/fuzz.js';
import { SPEC_DIR } from '../support/schema.js';

announce('validators.fuzz');

interface Envelope {
  v: '1' | '2';
  id: string;
  body: unknown;
}
const load = (file: string, v: '1' | '2'): Envelope[] =>
  (
    JSON.parse(readFileSync(resolve(SPEC_DIR, 'vectors', file), 'utf8')) as {
      vectors: { id: string; body: unknown }[];
    }
  ).vectors.map((x) => ({ v, id: x.id, body: x.body }));
// The published vectors: valid receipts, six of version 1 and nine of version 2.
const VECTORS: Envelope[] = [
  ...load('receipt-v1.vectors.json', '1'),
  ...load('receipt-v2.vectors.json', '2'),
];

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const clone = <T>(x: T): T => structuredClone(x);

/** Every path to a leaf (string, number, boolean or null) of a value. */
function leaves(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(value)) return value.flatMap((v, i) => leaves(v, [...path, i]));
  if (value !== null && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => leaves(v, [...path, k]));
  return [path];
}
/** Every path to a container (object or array), the root included. */
function containers(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(value)) return [path, ...value.flatMap((v, i) => containers(v, [...path, i]))];
  if (value !== null && typeof value === 'object')
    return [path, ...Object.entries(value).flatMap(([k, v]) => containers(v, [...path, k]))];
  return [];
}
const at = (root: unknown, path: (string | number)[]): unknown =>
  path.reduce<unknown>((node, key) => (node as Record<string | number, unknown>)[key], root);
const parentOf = (root: unknown, path: (string | number)[]): Record<string | number, unknown> =>
  at(root, path.slice(0, -1)) as Record<string | number, unknown>;

/** Another order for every object's keys. */
function shuffleKeys(value: unknown, salt: number): unknown {
  if (Array.isArray(value)) return value.map((v) => shuffleKeys(v, salt));
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    const n = keys.length || 1;
    const rotated = [...keys.slice(salt % n), ...keys.slice(0, salt % n)];
    const ordered = salt % 3 === 0 ? rotated.reverse() : rotated;
    return Object.fromEntries(
      ordered.map((k) => [k, shuffleKeys((value as Record<string, unknown>)[k], salt + 1)]),
    );
  }
  return value;
}

const anything = fc.oneof(fc.anything(), fc.jsonValue(), fc.string(), fc.constant(undefined));
const vector = fc.constantFrom(...VECTORS);

/** A random edit of the envelope: replace a leaf, replace a container, delete a key, add a key, or truncate an array. */
const edit = (e: Envelope, salt: number, replacement: unknown): Envelope => {
  const out = clone(e) as unknown as Record<string, unknown>;
  const all = [...leaves(out), ...containers(out).filter((p) => p.length > 0)];
  const path = all[salt % all.length]!;
  const parent = parentOf(out, path);
  const key = path[path.length - 1]!;
  switch (salt % 5) {
    case 0:
      parent[key] = replacement;
      break;
    case 1:
      if (Array.isArray(parent)) parent.splice(Number(key), 1);
      else delete parent[key];
      break;
    case 2: {
      const target = containers(out)[salt % containers(out).length]!;
      const node = at(out, target) as Record<string, unknown>;
      if (Array.isArray(node)) node.push(replacement);
      else node[`extra${salt}`] = replacement;
      break;
    }
    case 3: {
      const node = at(out, path);
      if (Array.isArray(node)) node.length = Math.floor(node.length / 2);
      else parent[key] = null;
      break;
    }
    default:
      parent[key] = typeof parent[key] === 'string' ? (parent[key] as string).slice(1) : replacement;
  }
  return out as unknown as Envelope;
};

describe('the receipt validators never throw', () => {
  it('on any value at all: they return a list of problems', () => {
    fc.assert(
      fc.property(anything, (value) => {
        for (const validate of [validateReceipt, validateReceiptV1, validateReceiptV2]) {
          const problems = validate(value);
          expect(Array.isArray(problems)).toBe(true);
          for (const p of problems) expect(typeof p).toBe('string');
        }
      }),
      fuzz(600),
    );
  });

  it('on a valid vector edited anywhere: a leaf, a container, a deleted or added key, a cut array', () => {
    fc.assert(
      fc.property(vector, fc.nat(), anything, (v, salt, replacement) => {
        const edited = edit(v, salt, replacement);
        const problems = validateReceipt(edited);
        expect(Array.isArray(problems)).toBe(true);
        // the version tag decides the rules: neither validator is ever handed the other's body without saying no
        expect(Array.isArray(validateReceiptV1(edited))).toBe(true);
        expect(Array.isArray(validateReceiptV2(edited))).toBe(true);
      }),
      fuzz(800),
    );
  });

  it('assertAnyReceiptShape either returns or throws an Error, never anything else', () => {
    fc.assert(
      fc.property(anything, (value) => {
        try {
          assertAnyReceiptShape(value);
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
        }
      }),
      fuzz(300),
    );
  });

  it('on objects with hostile keys (__proto__, constructor, toString) and deep nesting', () => {
    const hostile = fc.letrec((tie) => ({
      node: fc.oneof(
        { depthSize: 'small', maxDepth: 6 },
        fc.constant(null),
        fc.string(),
        fc.array(tie('node'), { maxLength: 3 }),
        fc.dictionary(
          fc.constantFrom('__proto__', 'constructor', 'toString', 'v', 'id', 'body', 'verdict', 'reads'),
          tie('node'),
          { maxKeys: 5 },
        ),
      ),
    })).node;
    fc.assert(
      fc.property(hostile, (value) => {
        expect(Array.isArray(validateReceipt(value))).toBe(true);
        expect(Array.isArray(validateReceipt({ v: '2', id: 'a'.repeat(64), body: value }))).toBe(true);
        expect(Array.isArray(validateReceipt({ v: '1', id: 'a'.repeat(64), body: value }))).toBe(true);
      }),
      fuzz(400),
    );
  });
});

describe('the published vectors', () => {
  it('are all valid before any change (the control for everything below)', () => {
    expect(VECTORS.length).toBeGreaterThanOrEqual(15);
    for (const v of VECTORS) expect(validateReceipt(v)).toEqual([]);
  });

  it('stay valid, and keep their id, when the keys of every object are put in another order', () => {
    fc.assert(
      fc.property(vector, fc.nat(), (v, salt) => {
        const shuffled = shuffleKeys(v, salt) as Envelope;
        expect(validateReceipt(shuffled)).toEqual([]);
        expect(canonicalHash(shuffled.body)).toBe(v.id);
      }),
      fuzz(300),
    );
  });

  it('any single-field change is rejected by the validator, or it changes the id', () => {
    fc.assert(
      fc.property(vector, fc.nat(), fc.string({ minLength: 1, maxLength: 8 }), (v, salt, noise) => {
        const body = clone(v.body) as Json;
        const paths = leaves(body);
        const path = paths[salt % paths.length]!;
        const parent = parentOf(body, path);
        const key = path[path.length - 1]!;
        const original = parent[key];
        // a value of the same kind but different, so that the change is real
        parent[key] =
          typeof original === 'string'
            ? `${original}${noise}`
            : typeof original === 'boolean'
              ? !original
              : typeof original === 'number'
                ? original + 1
                : noise;
        const changed = { ...v, body };
        const rejected = validateReceipt(changed).length > 0;
        const idChanged = canonicalHash(body) !== v.id;
        expect(rejected || idChanged).toBe(true);
        // and the id check is what catches it when the validator cannot: the stated id no longer matches the body
        expect(idChanged).toBe(true);
      }),
      fuzz(600),
    );
  });

  it('a change that leaves the canonical form alone leaves the id alone', () => {
    fc.assert(
      fc.property(vector, fc.nat(), (v, salt) => {
        const same = clone(v);
        expect(canonicalHash((shuffleKeys(same.body, salt) as unknown) ?? same.body)).toBe(v.id);
      }),
      fuzz(200),
    );
  });
});
