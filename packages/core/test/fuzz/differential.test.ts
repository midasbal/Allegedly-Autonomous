import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '../../src/bytes.js';
import { canonicalBytes, canonicalHash } from '../../src/canonical-json.js';
import { decideV2 } from '../../src/decide-v2.js';
import { recorderMessage } from '../../src/receipt.js';
import type { DecodedMatch } from '../../src/types-v2.js';
import { announce, FUZZ_LONG, FUZZ_SEED } from '../support/fuzz.js';
import { nastyString, views } from '../support/generators.js';
import { SPEC_DIR } from '../support/schema.js';

announce('differential');

// The TypeScript code against spec/differential_check.py, a separate implementation that shares no code with it. A fixed
// corpus is generated from the fixed seed, run through Python as a subprocess, and the two must agree on:
//   - the canonical bytes of a body, and its receipt id (SHA-256 of those bytes)
//   - the recorder message string of both versions
//   - whether a body has a canonical form at all (a lone surrogate has none)
//   - the decideV2 verdict reason and the matched namespace, from the same per-namespace matches.
const BODIES = FUZZ_LONG ? 8000 : 700;
const DECISIONS = FUZZ_LONG ? 6000 : 500;

type Json = null | boolean | string | Json[] | { [k: string]: Json };

const loadBodies = (file: string): Json[] =>
  (
    JSON.parse(readFileSync(resolve(SPEC_DIR, 'vectors', file), 'utf8')) as { vectors: { body: Json }[] }
  ).vectors.map((v) => v.body);
const SEEDS = [...loadBodies('receipt-v1.vectors.json'), ...loadBodies('receipt-v2.vectors.json')];

/** Every path to a string leaf or an object, from which a mutation can start. */
function paths(
  value: Json,
  at: (string | number)[] = [],
): { path: (string | number)[]; kind: 'leaf' | 'object' | 'array' }[] {
  if (Array.isArray(value))
    return [{ path: at, kind: 'array' }, ...value.flatMap((v, i) => paths(v, [...at, i]))];
  if (value !== null && typeof value === 'object')
    return [{ path: at, kind: 'object' }, ...Object.entries(value).flatMap(([k, v]) => paths(v, [...at, k]))];
  return [{ path: at, kind: 'leaf' }];
}
const nodeAt = (root: Json, path: (string | number)[]): Json =>
  path.reduce<Json>((node, key) => (node as Record<string | number, Json>)[key] as Json, root);

/** A vector body with a few random edits: new leaf values, renamed and added keys, with nasty unicode throughout. */
const mutatedBody: fc.Arbitrary<Json> = fc
  .tuple(
    fc.constantFrom(...SEEDS),
    fc.array(fc.tuple(fc.nat(), fc.nat(5), nastyString, nastyString, fc.boolean()), {
      minLength: 0,
      maxLength: 4,
    }),
  )
  .map(([seedBody, edits]) => {
    const body = structuredClone(seedBody);
    for (const [salt, kind, a, b, flag] of edits) {
      const all = paths(body);
      const target = all[salt % all.length]!;
      const node = nodeAt(body, target.path);
      if (target.kind === 'leaf' && target.path.length > 0) {
        const parent = nodeAt(body, target.path.slice(0, -1)) as Record<string | number, Json>;
        parent[target.path[target.path.length - 1]!] = kind % 3 === 0 ? flag : kind % 3 === 1 ? null : a;
      } else if (target.kind === 'object') {
        const object = node as { [k: string]: Json };
        if (kind % 2 === 0) object[a] = flag ? b : [a, b, null, true];
        else {
          // rename a key, so that the order of the keys changes with it
          const old = Object.keys(object)[salt % (Object.keys(object).length || 1)];
          if (old !== undefined) {
            const value = object[old]!;
            delete object[old];
            object[a] = value;
          }
        }
      } else if (target.kind === 'array') {
        (node as Json[]).push(b);
      }
    }
    return body;
  });

/** A body of no particular shape: nested objects and arrays of strings, booleans and nulls, with nasty names. */
const looseBody: fc.Arbitrary<Json> = fc.letrec((tie) => ({
  node: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    fc.constant(null),
    fc.boolean(),
    nastyString,
    fc.array(tie('node'), { maxLength: 4 }),
    fc.dictionary(nastyString, tie('node'), { maxKeys: 5 }),
  ),
})).node as fc.Arbitrary<Json>;

const bodyArb = fc.oneof({ weight: 3, arbitrary: mutatedBody }, { weight: 1, arbitrary: looseBody });

interface Corpus {
  items: (
    | { kind: 'body'; body: Json }
    | { kind: 'decide'; matches: DecodedMatch[]; expect: { reason: string; matched: string | null } }
  )[];
}

function buildCorpus(): Corpus {
  const bodies = fc.sample(bodyArb, { numRuns: BODIES, seed: FUZZ_SEED });
  const decisions = fc.sample(views, { numRuns: DECISIONS, seed: FUZZ_SEED + 1 });
  return {
    items: [
      ...bodies.map((body) => ({ kind: 'body' as const, body })),
      ...decisions.map((v) => {
        const d = decideV2({ views: v, policy: {} });
        return {
          kind: 'decide' as const,
          matches: d.decoded.matches,
          expect: { reason: d.verdict.reason, matched: d.decoded.selected?.namespace ?? null },
        };
      }),
    ],
  };
}

interface BodyResult {
  bytesHex?: string;
  id?: string;
  recorderV1?: string;
  recorderV2?: string;
  error?: true;
}
interface DecideResult {
  reason: string;
  matched: string | null;
}

/** What the TypeScript code gives for a body, in the form the Python script prints. */
function tsBody(body: Json): BodyResult {
  try {
    const id = canonicalHash(body);
    return {
      bytesHex: bytesToHex(canonicalBytes(body)),
      id,
      recorderV1: recorderMessage(id, '1'),
      recorderV2: recorderMessage(id, '2'),
    };
  } catch {
    return { error: true };
  }
}

describe('TypeScript against the independent Python implementation', () => {
  it(`agree on ${BODIES} bodies and ${DECISIONS} decisions, from the fixed seed`, () => {
    const corpus = buildCorpus();
    expect(corpus.items.length).toBeGreaterThanOrEqual(1000);

    const dir = mkdtempSync(join(tmpdir(), 'allegedly-differential-'));
    const file = join(dir, 'corpus.json');
    // the corpus holds lone surrogates, which a JSON text must carry as escapes: JSON.stringify writes them that way
    writeFileSync(
      file,
      JSON.stringify(corpus.items.map((i) => (i.kind === 'body' ? i : { kind: i.kind, matches: i.matches }))),
    );
    let out: string;
    try {
      out = execFileSync('python3', ['-I', resolve(SPEC_DIR, 'differential_check.py'), file], {
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        timeout: 60_000,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const python = JSON.parse(out) as (BodyResult | DecideResult)[];
    expect(python).toHaveLength(corpus.items.length);

    const disagreements: { item: unknown; typescript: unknown; python: unknown }[] = [];
    let canonical = 0;
    let refused = 0;
    corpus.items.forEach((item, i) => {
      if (item.kind === 'body') {
        const ts = tsBody(item.body);
        const py = python[i] as BodyResult;
        if (ts.error) refused++;
        else canonical++;
        if (JSON.stringify(ts) !== JSON.stringify(py))
          disagreements.push({ item: item.body, typescript: ts, python: py });
      } else {
        const py = python[i] as DecideResult;
        if (item.expect.reason !== py.reason || item.expect.matched !== py.matched)
          disagreements.push({ item: item.matches, typescript: item.expect, python: py });
      }
    });

    if (disagreements.length > 0) {
      // the smallest case, which is the one to read first
      const smallest = [...disagreements].sort(
        (a, b) => JSON.stringify(a.item).length - JSON.stringify(b.item).length,
      )[0]!;
      throw new Error(
        `${disagreements.length} of ${corpus.items.length} items disagree. Minimal case:\n${JSON.stringify(smallest, null, 2)}`,
      );
    }
    // the corpus must have exercised both outcomes, or it agreed by never meeting the hard cases
    expect(canonical).toBeGreaterThan(300);
    expect(refused).toBeGreaterThan(10);
    console.log(
      `[fuzz] differential: seed ${FUZZ_SEED}, ${corpus.items.length} items (${BODIES} bodies of which ${refused} have no canonical form, ${DECISIONS} decisions): TypeScript and Python agree`,
    );
  });

  it('the Python recorder message for each version is the prefix and the id, and the prefixes differ', () => {
    const id = canonicalHash({ a: 1 === 1 ? 'x' : 'y' });
    expect(recorderMessage(id, '1')).toBe(`allegedly-autonomous/receipt/v1:${id}`);
    expect(recorderMessage(id, '2')).toBe(`allegedly-autonomous/receipt/v2:${id}`);
    expect(recorderMessage(id, '1')).not.toBe(recorderMessage(id, '2'));
  });
});
