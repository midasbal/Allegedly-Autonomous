import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '../../src/bytes.js';
import { AccountAddress } from '@concordium/web-sdk';
import { privateKeyToAccount } from 'viem/accounts';
import { canonicalBindingMessage } from '../../../binding/src/message.js';
import { canonicalBytes, canonicalHash, canonicalJson, sha256Hex } from '../../src/canonical-json.js';
import { decideV2 } from '../../src/decide-v2.js';
import { applyMandate, assessMandate, buildMandate } from '../../src/mandate.js';
import { recorderMessage } from '../../src/receipt.js';
import type { DecodedMatch, DecodedV2 } from '../../src/types-v2.js';
import { announce, FUZZ_LONG, FUZZ_SEED } from '../support/fuzz.js';
import { nastyString, views } from '../support/generators.js';
import {
  OWNERS,
  address,
  amount,
  hexOf,
  hexString,
  mandateInput,
  net,
  owner,
} from '../support/mandate-generators.js';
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

const BINDINGS = FUZZ_LONG ? 8000 : 600;
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.split('');
const lowerHex = fc.constantFrom(...'0123456789abcdef'.split(''));
const hexOfLength = (n: number): fc.Arbitrary<string> =>
  fc.array(lowerHex, { minLength: n, maxLength: n }).map((a) => a.join(''));
const mostlyValid = <T>(valid: fc.Arbitrary<T>, invalid: fc.Arbitrary<T>): fc.Arbitrary<T> =>
  fc.oneof({ weight: 8, arbitrary: valid }, { weight: 1, arbitrary: invalid });

const validAccount = fc
  .uint8Array({ minLength: 32, maxLength: 32 })
  .map((b) => AccountAddress.fromBuffer(Uint8Array.from(b).buffer).address);
const account = mostlyValid(
  validAccount,
  fc.oneof(
    // a real address with one character changed: its checksum no longer holds
    fc.tuple(validAccount, fc.nat(), fc.constantFrom(...BASE58)).map(([a, at, ch]) => {
      const i = at % a.length;
      return a[i] === ch ? a : `${a.slice(0, i)}${ch}${a.slice(i + 1)}`;
    }),
    fc.array(fc.constantFrom(...BASE58), { minLength: 40, maxLength: 60 }).map((a) => a.join('')),
    fc.constantFrom('', 'x', '0OIl'),
  ),
);
const u64Text = mostlyValid(
  fc.oneof(
    fc.bigInt({ min: 0n, max: (1n << 64n) - 1n }).map(String),
    fc.constantFrom('0', '1', '12801', '12802', '18446744073709551615'),
  ),
  fc.constantFrom(
    '18446744073709551616',
    '99999999999999999999999',
    '-1',
    '01',
    '',
    '1.5',
    'abc',
    ' 1',
    '0x10',
  ),
);
const genesis = mostlyValid(
  hexOfLength(64),
  fc.oneof(
    hexOfLength(64).map((h) =>
      h
        .toUpperCase()
        .replace(/^([0-9A-F])/, 'A$1')
        .slice(0, 64),
    ),
    hexOfLength(63),
    hexOfLength(65),
    fc.constant(''),
  ),
);
const namespaceText = mostlyValid(
  fc.oneof(
    fc.constant('eip155'),
    fc.bigInt({ min: 0n, max: 10n ** 20n - 1n }).map((n) => `eip155:${n}`),
    fc.constantFrom('eip155:1', 'eip155:84532', 'eip155:8453', 'eip155:0'),
  ),
  fc.constantFrom(
    'eip155:',
    'eip155:01',
    'eip155:-1',
    'EIP155',
    'eip155:1:2',
    'solana:1',
    '',
    'eip155:100000000000000000000',
    ' eip155',
    'eip155 ',
  ),
);
const publicKeyHex = mostlyValid(
  fc
    .uint8Array({ minLength: 32, maxLength: 32 })
    .filter((k) => k.some((b) => b !== 0))
    .map((k) => privateKeyToAccount(`0x${Buffer.from(k).toString('hex')}`).publicKey.slice(2)),
  fc.oneof(
    hexOfLength(128),
    hexOfLength(66).map((h) => `02${h.slice(2)}`),
    hexOfLength(130).map((h) => `05${h.slice(2)}`),
  ),
);
const bindingCase = fc.record({
  account,
  keyRegistry: fc.record({ index: u64Text, subindex: u64Text }),
  genesisHash: genesis,
  namespace: namespaceText,
  publicKeyHex,
});

/** What the TypeScript gives for a binding request: the canonical bytes and their SHA-256, or an error. */
function tsBinding(item: {
  account: string;
  keyRegistry: { index: string; subindex: string };
  genesisHash: string;
  namespace: string;
  publicKeyHex: string;
}): Record<string, unknown> {
  try {
    const bytes = canonicalBindingMessage({
      account: item.account,
      keyRegistry: item.keyRegistry,
      genesisHash: item.genesisHash,
      namespace: item.namespace,
      publicKey: Uint8Array.from(item.publicKeyHex.match(/../g) ?? [], (p) => parseInt(p, 16)),
    });
    return { bytesHex: bytesToHex(bytes), sha256: sha256Hex(bytes) };
  } catch {
    return { error: true };
  }
}

const MANDATES = FUZZ_LONG ? 8000 : 500;
const PINS = FUZZ_LONG ? 8000 : 600;

/** One owner mandate case: stored bytes, an agent owner, a block time and a payment, drawn around the mandate's own fields. */
const mandateCase = fc
  .tuple(
    mandateInput,
    fc.constantFrom(0, 0, 0, 1, 1, 2, 3),
    fc.nat(),
    fc.constantFrom(';', '=', '|', ' ', '"', '\n', 'é', ':', '0', 'x', '-'),
    hexString(0, 60),
    owner,
    fc.integer({ min: -2, max: 2 }),
    fc.boolean(),
    fc.constantFrom<'enforce' | 'require'>('enforce', 'require'),
    address,
    address,
    net,
    amount,
    fc.constantFrom(0, 1, 2, 3),
  )
  .map(
    ([
      input,
      mode,
      at,
      ch,
      junk,
      otherOwner,
      slotShift,
      sameOwner,
      policy,
      otherAddr,
      otherAddr2,
      otherNet,
      otherAmount,
      which,
    ]) => {
      const text = buildMandate(input);
      const i = at % text.length;
      const valueHex =
        mode === 0
          ? hexOf(text)
          : mode === 1
            ? hexOf(text.slice(0, i) + ch + text.slice(i + 1))
            : mode === 2
              ? junk.toLowerCase()
              : at % 2 === 0
                ? null
                : '';
      const max = input.max === undefined ? undefined : BigInt(input.max);
      return {
        valueHex,
        agentOwner: sameOwner ? input.owner : otherOwner,
        slotUnix: Number(input.exp) + slotShift,
        policy,
        network: which === 0 ? otherNet : input.net,
        asset: which === 1 ? otherAddr : (input.asset ?? otherAddr),
        payTo: which === 2 ? otherAddr2 : (input.payees?.[0] ?? otherAddr2),
        value: String(which === 3 ? otherAmount : (max ?? otherAmount)),
      };
    },
  );

/** One decision with a pin: random views, an owner that is the selected one half of the time, and maybe a continuation. */
const pinCase = fc
  .tuple(
    views,
    fc.nat(),
    fc.constantFrom(true, true, true, false),
    fc.constantFrom<string | undefined>(undefined, `0x${'ab'.repeat(20)}`, `0x${'ab'.repeat(20)}`),
    fc.constantFrom(0, 1, 1, 1, 2),
  )
  .map(([v, salt, useSelected, continuedFrom, kind]) => {
    const plain = decideV2({ views: v, policy: {} });
    const chosen = useSelected ? plain.decoded.selected?.keyOwner : OWNERS[salt % OWNERS.length];
    return {
      views: v,
      matches: plain.decoded.matches,
      ...(kind === 0 ? {} : chosen !== undefined ? { expectedOwner: chosen } : {}),
      ...(continuedFrom !== undefined ? { continuedFrom } : {}),
    } as { views: typeof v; matches: DecodedMatch[]; expectedOwner?: string; continuedFrom?: string };
  });

/**
 * Cases of each kind that are GUARANTEED, whatever the seed: a fixed number per kind, drawn from the same generator (from
 * the seed, so the run is still reproducible) and kept by what each one actually is. The random cases are added to these, not
 * relied on to include every kind: a coverage floor that only the luck of a seed meets fails at the seeds that are unlucky
 * (seed 424242 drew four continuations, and the floor is more than five).
 */
const FORCED_PER_KIND = 10;
function forced<T>(
  generator: fc.Arbitrary<T>,
  seed: number,
  kinds: readonly string[],
  classify: (item: T) => string,
): T[] {
  const taken = new Map<string, number>(kinds.map((k) => [k, 0]));
  const out: T[] = [];
  for (let round = 0; round < 40 && [...taken.values()].some((n) => n < FORCED_PER_KIND); round++) {
    for (const item of fc.sample(generator, { numRuns: 500, seed: seed + round * 1000 })) {
      const kind = classify(item);
      const n = taken.get(kind);
      if (n === undefined || n >= FORCED_PER_KIND) continue;
      taken.set(kind, n + 1);
      out.push(item);
    }
  }
  const short = [...taken].filter(([, n]) => n < FORCED_PER_KIND).map(([k]) => k);
  if (short.length > 0)
    throw new Error(
      `the generator could not produce ${FORCED_PER_KIND} cases of each kind: short of ${short.join(', ')}`,
    );
  return out;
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

  it(`agree on ${MANDATES} owner mandates and ${PINS} decisions with a pin, from the fixed seed`, () => {
    const mandates = [
      ...fc.sample(mandateCase, { numRuns: MANDATES, seed: FUZZ_SEED + 2 }),
      // every status of a stored mandate, a fixed number of times each, whatever the seed
      ...forced(
        mandateCase,
        FUZZ_SEED + 20,
        ['absent', 'stale', 'malformed', 'expired', 'valid'],
        (m) => assessMandate({ valueHex: m.valueHex, agentOwner: m.agentOwner, slotUnix: m.slotUnix }).status,
      ),
    ];
    const pins = [
      ...fc.sample(pinCase, { numRuns: PINS, seed: FUZZ_SEED + 3 }),
      // the continuation of a pin, a fixed number of times, whatever the seed
      ...forced(pinCase, FUZZ_SEED + 30, ['continued'], (p) => {
        const pin = {
          ...(p.expectedOwner !== undefined ? { expectedOwner: p.expectedOwner } : {}),
          ...(p.continuedFrom !== undefined ? { continuedFrom: p.continuedFrom } : {}),
        };
        return decideV2({ views: p.views, policy: Object.keys(pin).length > 0 ? { pin } : {} }).pin.result;
      }),
    ];
    const items = [
      ...mandates.map((m) => ({ kind: 'mandate' as const, ...m })),
      ...pins.map((p) => ({ kind: 'pin' as const, ...p })),
    ];
    const dir = mkdtempSync(join(tmpdir(), 'allegedly-differential-'));
    const file = join(dir, 'corpus.json');
    writeFileSync(file, JSON.stringify(items));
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
    const python = JSON.parse(out) as Record<string, unknown>[];
    expect(python).toHaveLength(items.length);

    const disagreements: { item: unknown; typescript: unknown; python: unknown }[] = [];
    const seen = { absent: 0, stale: 0, malformed: 0, expired: 0, valid: 0, continued: 0 };
    items.forEach((item, i) => {
      let ts: Record<string, unknown>;
      if (item.kind === 'mandate') {
        const slotUnix = item.slotUnix;
        const assessed = assessMandate({ valueHex: item.valueHex, agentOwner: item.agentOwner, slotUnix });
        const applied = applyMandate({
          verdict: { decision: 'accept', reason: 'accountable' },
          decoded: { matches: [], selected: null } as unknown as DecodedV2,
          policy: item.policy,
          valueHex: item.valueHex,
          slotUnix,
          agentOwner: item.agentOwner,
          payment: { network: item.network, asset: item.asset, payTo: item.payTo, value: item.value },
        });
        const verdict = applied.verdict;
        seen[assessed.status]++;
        ts = {
          status: assessed.status,
          parsed: assessed.parsed ?? null,
          decision: verdict.decision,
          reason: verdict.reason,
          field:
            'detail' in verdict && verdict.detail !== undefined
              ? (verdict.detail as { field: string }).field
              : null,
        };
      } else {
        const pin = {
          ...(item.expectedOwner !== undefined ? { expectedOwner: item.expectedOwner } : {}),
          ...(item.continuedFrom !== undefined ? { continuedFrom: item.continuedFrom } : {}),
        };
        // no pin fields means no pin at all, as in a real policy (an empty pin object would count as a pin that passes)
        const d = decideV2({ views: item.views, policy: Object.keys(pin).length > 0 ? { pin } : {} });
        if (d.pin.result === 'continued') seen.continued++;
        ts = { reason: d.verdict.reason, pin: d.pin.result };
      }
      const py = python[i]!;
      if (canonicalJson(ts) !== canonicalJson(py)) disagreements.push({ item, typescript: ts, python: py });
    });
    if (disagreements.length > 0)
      throw new Error(
        `${disagreements.length} of ${items.length} items disagree. First:\n${JSON.stringify(disagreements[0], null, 2)}`,
      );
    // the corpus met every status and the continuation, or it agreed by never meeting the hard cases
    for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(5);
    console.log(
      `[fuzz] differential: seed ${FUZZ_SEED}, ${items.length} items (${MANDATES} mandates: ${JSON.stringify(seen)}; ${PINS} pin decisions): TypeScript and Python agree`,
    );
  });

  it(`agree on the CIS-8 canonical binding bytes of ${BINDINGS} generated requests, in both namespace forms, byte for byte`, () => {
    const requests = fc.sample(bindingCase, { numRuns: BINDINGS, seed: FUZZ_SEED + 4 });
    const dir = mkdtempSync(join(tmpdir(), 'allegedly-differential-'));
    const file = join(dir, 'corpus.json');
    writeFileSync(file, JSON.stringify(requests.map((r) => ({ kind: 'binding', ...r }))));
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
    const python = JSON.parse(out) as Record<string, unknown>[];
    expect(python).toHaveLength(requests.length);

    const disagreements: { item: unknown; typescript: unknown; python: unknown }[] = [];
    let built = 0;
    let refused = 0;
    let legacy = 0;
    let chained = 0;
    requests.forEach((item, i) => {
      const ts = tsBinding(item);
      if (ts['error'] === true) refused++;
      else {
        built++;
        if (item.namespace === 'eip155') legacy++;
        else chained++;
      }
      if (canonicalJson(ts) !== canonicalJson(python[i]!))
        disagreements.push({ item, typescript: ts, python: python[i] });
    });
    if (disagreements.length > 0)
      throw new Error(
        `${disagreements.length} of ${requests.length} requests disagree. First:\n${JSON.stringify(disagreements[0], null, 2)}`,
      );
    // the corpus built bytes in both namespace forms and met refusals, or it agreed by never meeting the hard cases
    expect(legacy).toBeGreaterThan(20);
    expect(chained).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(40);
    console.log(
      `[fuzz] differential: seed ${FUZZ_SEED}, ${requests.length} binding requests (${built} built: ${legacy} legacy, ${chained} eip155:<chain id>; ${refused} refused by both): TypeScript and Python agree byte for byte`,
    );
  });

  it('the Python recorder message for each version is the prefix and the id, and the prefixes differ', () => {
    const id = canonicalHash({ a: 1 === 1 ? 'x' : 'y' });
    expect(recorderMessage(id, '1')).toBe(`allegedly-autonomous/receipt/v1:${id}`);
    expect(recorderMessage(id, '2')).toBe(`allegedly-autonomous/receipt/v2:${id}`);
    expect(recorderMessage(id, '1')).not.toBe(recorderMessage(id, '2'));
  });
});
