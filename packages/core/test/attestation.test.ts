import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ATTESTATION_FAILURES,
  ATTESTATION_KEY,
  anchorText,
  applyAttestation,
  attestationNonce,
  checkStatement,
  dayNumber,
  evaluateAttestation,
  firstFailure,
  formatAnchor,
  latestBirthForAge,
  parseAnchor,
  parseAttestationRequirement,
  presentationCanonicalBytes,
  presentationRefOf,
  presentationSha256,
  ymdOfUnix,
  type AttestationDecoded,
  type AttestationInput,
  type ContextBlockFacts,
  type PresentedStatement,
  type ProofFacts,
  type StatementRequirement,
} from '../src/attestation.js';
import type { DecodedV2, VerdictV2 } from '../src/types-v2.js';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const ACCEPT: VerdictV2 = { decision: 'accept', reason: 'accountable' };
const decodedV2 = (): DecodedV2 => ({
  matches: [],
  selected: null,
  agentUri: null,
  metadataHash: null,
  agentWallet: null,
  agentWalletIsOwner: null,
});

describe('the anchor', () => {
  const hash = sha('x');
  it('is v=1;sha256= and 64 lowercase hex, 75 bytes in all, and parses back', () => {
    expect(formatAnchor(hash)).toBe(`v=1;sha256=${hash}`);
    expect(formatAnchor(hash)).toHaveLength(75);
    expect(parseAnchor(formatAnchor(hash))).toBe(hash);
    expect(ATTESTATION_KEY).toBe('aa/attestation');
  });
  it.each([
    '',
    `v=2;sha256=${hash}`,
    `v=1;sha256=${hash.toUpperCase()}`,
    `v=1;sha256=${hash.slice(1)}`,
    `v=1;sha256=${hash}0`,
    ` v=1;sha256=${hash}`,
    `v=1;sha256=${hash} `,
    `v=1;sha256=${hash}\n`,
    `v=1; sha256=${hash}`,
    `V=1;sha256=${hash}`,
    `v=1;sha256=${hash};x=1`,
    `sha256=${hash}`,
  ])('refuses %j', (text) => {
    expect(parseAnchor(text)).toBeNull();
  });
  it('reads the stored bytes as UTF-8 text, and an empty or missing entry as no anchor', () => {
    expect(anchorText(null)).toBeNull();
    expect(anchorText('')).toBeNull();
    expect(anchorText(Buffer.from(formatAnchor(hash)).toString('hex'))).toBe(formatAnchor(hash));
    // bytes that are not UTF-8 are text that is not the grammar
    expect(parseAnchor(anchorText('ff')!)).toBeNull();
  });
});

describe('the presentation canonical bytes (RFC 8785)', () => {
  const p = { b: 2, a: { z: [3, 1], y: 'é' }, c: null };
  it('are sorted by key, with no spaces, as UTF-8', () => {
    expect(new TextDecoder().decode(presentationCanonicalBytes(p))).toBe(
      '{"a":{"y":"é","z":[3,1]},"b":2,"c":null}',
    );
  });
  it('do not depend on the order or the spacing the file was written with', () => {
    const one = JSON.parse('{"a":1,"b":{"x":1,"y":2}}') as unknown;
    const two = JSON.parse('{ "b" : { "y":2, "x":1 },\n  "a":1 }') as unknown;
    expect(presentationSha256(one)).toBe(presentationSha256(two));
  });
  it('change with one byte of the content', () => {
    expect(presentationSha256({ a: 'x' })).not.toBe(presentationSha256({ a: 'y' }));
    expect(presentationSha256({ a: 'x' })).toBe(sha('{"a":"x"}'));
  });
  it('refuse what RFC 8785 cannot hold', () => {
    expect(() => presentationCanonicalBytes({ a: Number.NaN })).toThrow();
    expect(() => presentationCanonicalBytes({ a: undefined })).toThrow();
  });
});

describe('the nonce', () => {
  it('is the SHA-256 of the domain, the token address and the owner account, joined with |', () => {
    const t = '2ZxQk1Jm8dWvgNVhGAbq9mzQ6dHxXG3U7rWuhxYtM4UxiQhgxF';
    const o = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
    expect(attestationNonce(t, o)).toBe(sha(`allegedly-autonomous/owner-attestation/v1|${t}|${o}`));
  });
  it('changes with the token and with the owner', () => {
    expect(attestationNonce('a', 'b')).not.toBe(attestationNonce('a', 'c'));
    expect(attestationNonce('a', 'b')).not.toBe(attestationNonce('c', 'b'));
    expect(attestationNonce('a', 'b')).not.toBe(attestationNonce('b', 'a'));
  });
});

describe("dates, which are the pinned block's and never the local clock's", () => {
  it('turn a unix time into a UTC calendar date', () => {
    expect(ymdOfUnix(0)).toBe('19700101');
    expect(ymdOfUnix(Date.UTC(2026, 11, 3, 23, 59, 59) / 1000)).toBe('20261203');
    expect(ymdOfUnix(Date.UTC(2026, 11, 4, 0, 0, 0) / 1000)).toBe('20261204');
  });
  it('numbers only real days', () => {
    expect(dayNumber('19700102')).toBe(1);
    for (const bad of ['20260230', '20261301', '20260100', '2026123', '2026-12-03', '', 'abcdefgh'])
      expect(dayNumber(bad), bad).toBeNull();
    expect(dayNumber('20240229')).not.toBeNull();
    expect(dayNumber('20230229')).toBeNull();
  });
  it('find the latest date of birth for an age, with the leap day clamped', () => {
    expect(latestBirthForAge('20261203', 18)).toBe('20081203');
    expect(latestBirthForAge('20280229', 18)).toBe('20100228');
    expect(latestBirthForAge('20240229', 4)).toBe('20200229');
    expect(latestBirthForAge('20260230', 18)).toBeNull();
    expect(latestBirthForAge('00050101', 18)).toBeNull();
  });
});

describe('the requirement', () => {
  const ok = { maxAgeSeconds: 3600, statements: [{ type: 'minAge', years: 18 }] };
  it('reads a good one, and returns a copy', () => {
    const r = parseAttestationRequirement({
      maxAgeSeconds: 3600,
      statements: [
        { type: 'minAge', years: 18 },
        { type: 'idNotExpired' },
        { type: 'countryIn', countries: ['DE', 'DK'] },
      ],
    });
    expect(r.ok && r.requirement.statements).toHaveLength(3);
  });
  it.each([
    ['not an object', null],
    ['an array', []],
    ['an unknown field', { ...ok, extra: 1 }],
    ['no max age', { statements: ok.statements }],
    ['a zero max age', { ...ok, maxAgeSeconds: 0 }],
    ['a fractional max age', { ...ok, maxAgeSeconds: 1.5 }],
    ['a max age over 30 days', { ...ok, maxAgeSeconds: 2_592_001 }],
    ['a max age as text', { ...ok, maxAgeSeconds: '3600' }],
    ['no statements', { ...ok, statements: [] }],
    ['four statements', { ...ok, statements: [1, 2, 3, 4].map(() => ({ type: 'idNotExpired' })) }],
    ['a repeated statement', { ...ok, statements: [{ type: 'idNotExpired' }, { type: 'idNotExpired' }] }],
    ['an unknown statement type', { ...ok, statements: [{ type: 'taxId' }] }],
    ['an unknown field on a statement', { ...ok, statements: [{ type: 'idNotExpired', years: 1 }] }],
    ['years of zero', { ...ok, statements: [{ type: 'minAge', years: 0 }] }],
    ['years of 151', { ...ok, statements: [{ type: 'minAge', years: 151 }] }],
    ['no years', { ...ok, statements: [{ type: 'minAge' }] }],
    ['no countries', { ...ok, statements: [{ type: 'countryIn', countries: [] }] }],
    ['a lower-case country', { ...ok, statements: [{ type: 'countryIn', countries: ['de'] }] }],
    ['a three-letter country', { ...ok, statements: [{ type: 'countryIn', countries: ['DEU'] }] }],
    ['a repeated country', { ...ok, statements: [{ type: 'countryIn', countries: ['DE', 'DE'] }] }],
    [
      '33 countries',
      {
        ...ok,
        statements: [
          {
            type: 'countryIn',
            countries: Array.from(
              { length: 33 },
              (_, i) =>
                `${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`,
            ),
          },
        ],
      },
    ],
  ])('refuses %s', (_name, value) => {
    expect(parseAttestationRequirement(value).ok).toBe(false);
  });
});

describe("statement bounds, on the pinned block's date", () => {
  const range = (attributeTag: string, lower: string, upper: string): PresentedStatement => ({
    type: 'AttributeInRange',
    attributeTag,
    lower,
    upper,
  });
  const set = (...set: string[]): PresentedStatement => ({
    type: 'AttributeInSet',
    attributeTag: 'countryOfResidence',
    set,
  });
  const PINNED = '20261203';

  it('minAge: the exclusive upper bound is the day after the latest allowed birth date', () => {
    // 18 on 2026-12-03 means born on or before 2008-12-03, so upper may be at most 2008-12-04
    expect(
      checkStatement({ type: 'minAge', years: 18 }, [range('dob', '19000101', '20081204')], PINNED),
    ).toEqual({ ok: true });
    expect(
      checkStatement({ type: 'minAge', years: 18 }, [range('dob', '19000101', '20081205')], PINNED),
    ).toEqual({ ok: false, detail: 'bound' });
    expect(
      checkStatement({ type: 'minAge', years: 18 }, [range('dob', '19000101', '20080101')], PINNED),
    ).toEqual({ ok: true });
  });
  it('minAge: the same statement holds on one date and not on an earlier one', () => {
    const s = [range('dob', '19000101', '20081204')];
    expect(checkStatement({ type: 'minAge', years: 18 }, s, '20261203').ok).toBe(true);
    expect(checkStatement({ type: 'minAge', years: 18 }, s, '20261202').ok).toBe(false);
  });
  it('minAge: missing when there is no dob range, and a statement about another attribute does not count', () => {
    expect(checkStatement({ type: 'minAge', years: 18 }, [], PINNED)).toEqual({
      ok: false,
      detail: 'missing',
    });
    expect(
      checkStatement(
        { type: 'minAge', years: 18 },
        [range('idDocExpiresAt', '19000101', '20000101')],
        PINNED,
      ),
    ).toEqual({ ok: false, detail: 'missing' });
  });
  it('minAge: an upper bound that is not a date cannot hold', () => {
    expect(checkStatement({ type: 'minAge', years: 18 }, [range('dob', '19000101', 'soon')], PINNED).ok).toBe(
      false,
    );
  });
  it('idNotExpired: the lower bound must be the pinned date or later', () => {
    expect(
      checkStatement({ type: 'idNotExpired' }, [range('idDocExpiresAt', '20261203', '99991231')], PINNED).ok,
    ).toBe(true);
    expect(
      checkStatement({ type: 'idNotExpired' }, [range('idDocExpiresAt', '20261204', '99991231')], PINNED).ok,
    ).toBe(true);
    expect(
      checkStatement({ type: 'idNotExpired' }, [range('idDocExpiresAt', '20261202', '99991231')], PINNED),
    ).toEqual({ ok: false, detail: 'bound' });
    expect(checkStatement({ type: 'idNotExpired' }, [], PINNED)).toEqual({ ok: false, detail: 'missing' });
  });
  it('countryIn: every member of the proven set must be allowed', () => {
    const need: StatementRequirement = { type: 'countryIn', countries: ['DE', 'DK', 'FR'] };
    expect(checkStatement(need, [set('DK')], PINNED).ok).toBe(true);
    expect(checkStatement(need, [set('DE', 'DK', 'FR')], PINNED).ok).toBe(true);
    expect(checkStatement(need, [set('DK', 'US')], PINNED)).toEqual({ ok: false, detail: 'bound' });
    expect(checkStatement(need, [set()], PINNED).ok).toBe(false);
    expect(checkStatement(need, [], PINNED)).toEqual({ ok: false, detail: 'missing' });
  });
  it('any one statement of the right kind that holds is enough, and extra statements are ignored', () => {
    const need: StatementRequirement = { type: 'countryIn', countries: ['DK'] };
    expect(checkStatement(need, [set('US'), set('DK'), range('dob', '1', '2')], PINNED).ok).toBe(true);
  });
});

describe('evaluating one attestation', () => {
  const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
  const TOKEN = 'TokenAddressForTheTest';
  const PRESENTATION = { some: 'presentation' };
  const PINNED = '2026-12-03T12:00:00.000Z';
  const CTX_HASH = 'c'.repeat(64);
  const nonce = attestationNonce(TOKEN, OWNER);
  const proof = (over: Partial<ProofFacts> = {}): ProofFacts => ({
    verified: true,
    credId: 'a'.repeat(96),
    account: OWNER,
    status: 'Active',
    nonce,
    resourceId: TOKEN,
    contextBlockHash: CTX_HASH,
    statements: [
      { type: 'AttributeInRange', attributeTag: 'dob', lower: '19000101', upper: '20081204' },
      { type: 'AttributeInRange', attributeTag: 'idDocExpiresAt', lower: '20261203', upper: '99991231' },
      { type: 'AttributeInSet', attributeTag: 'countryOfResidence', set: ['DK'] },
    ],
    ...over,
  });
  const ctx = (over: Partial<ContextBlockFacts> = {}): ContextBlockFacts => ({
    hash: CTX_HASH,
    found: true,
    finalized: true,
    slotTime: '2026-12-03T11:30:00.000Z',
    ...over,
  });
  const input = (over: Partial<AttestationInput> = {}): AttestationInput => ({
    requirement: {
      maxAgeSeconds: 3600,
      statements: [
        { type: 'minAge', years: 18 },
        { type: 'idNotExpired' },
        { type: 'countryIn', countries: ['DK', 'DE'] },
      ],
    },
    presentation: PRESENTATION,
    anchor: formatAnchor(presentationSha256(PRESENTATION)),
    expected: { nonce, resourceId: TOKEN, owner: OWNER },
    pinnedSlotTime: PINNED,
    proof: proof(),
    contextBlock: ctx(),
    ...over,
  });
  const failures = (d: AttestationDecoded): string[] =>
    d.checks.filter((c) => c.result === 'fail').map((c) => c.name);

  it('no presentation is absent, with no checks', () => {
    const d = evaluateAttestation(input({ presentation: null }));
    expect(d).toEqual({
      status: 'absent',
      presentationSha256: null,
      statements: [],
      credential: null,
      contextBlock: null,
      checks: [],
    });
  });
  it('everything right is valid, and records the age of the context block', () => {
    const d = evaluateAttestation(input());
    expect(d.status).toBe('valid');
    expect(d.contextBlock).toEqual({
      hash: CTX_HASH,
      slotTime: '2026-12-03T11:30:00.000Z',
      ageSeconds: '1800',
    });
    expect(d.checks.every((c) => c.result === 'pass')).toBe(true);
  });
  it('is a pure function: the same input, the same answer', () => {
    expect(evaluateAttestation(input())).toEqual(evaluateAttestation(input()));
  });

  it('hash: anything but the anchored presentation skips every other check', () => {
    const d = evaluateAttestation(input({ anchor: formatAnchor(sha('other')) }));
    expect(failures(d)).toEqual(['hash']);
    expect(d.checks.slice(1).every((c) => c.result === 'skip' && c.detail === 'hash_failed')).toBe(true);
    expect(d.status).toBe('invalid');
    expect(firstFailure(d)).toBe('hash');
  });
  it('hash: a presentation that is too large or cannot be canonicalized fails the hash and records no hash', () => {
    const big = evaluateAttestation(input({ presentation: { blob: 'x'.repeat(40_000) } }));
    expect(big.checks[0]).toEqual({ name: 'hash', result: 'fail', detail: 'too_large' });
    expect(big.presentationSha256).toBeNull();
    const nan = evaluateAttestation(input({ presentation: { n: Number.NaN } }));
    expect(nan.checks[0]).toEqual({ name: 'hash', result: 'fail', detail: 'not_canonical' });
  });
  it('proof: an unverified proof skips what depends on it', () => {
    const d = evaluateAttestation(input({ proof: proof({ verified: false, why: 'verification_failed' }) }));
    expect(failures(d)).toEqual(['proof']);
    expect(d.checks.filter((c) => c.result === 'skip').map((c) => c.name)).toContain('statement:minAge');
    expect(d.statements).toEqual([]);
  });
  it('status: only Active passes', () => {
    for (const status of ['NotActivated', 'Expired'] as const)
      expect(failures(evaluateAttestation(input({ proof: proof({ status }) })))).toEqual(['status']);
    expect(failures(evaluateAttestation(input({ proof: proof({ status: null }) })))).toEqual(['status']);
  });
  it('owner: another account fails, and so does no account', () => {
    expect(
      failures(
        evaluateAttestation(
          input({ proof: proof({ account: '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann' }) }),
        ),
      ),
    ).toEqual(['owner']);
    expect(failures(evaluateAttestation(input({ proof: proof({ account: null }) })))).toEqual(['owner']);
  });
  it('nonce: the wrong nonce and the wrong resource id both fail it, with different details', () => {
    const a = evaluateAttestation(input({ proof: proof({ nonce: sha('x') }) }));
    const b = evaluateAttestation(input({ proof: proof({ resourceId: 'Other' }) }));
    expect(failures(a)).toEqual(['nonce']);
    expect(a.checks.find((c) => c.name === 'nonce')?.detail).toBe('nonce');
    expect(b.checks.find((c) => c.name === 'nonce')?.detail).toBe('resource');
  });
  it('context: not looked up, a different hash than the proof names, unknown, not finalized, after the pinned block', () => {
    const detail = (d: AttestationDecoded): string | undefined =>
      d.checks.find((c) => c.name === 'context')?.detail;
    expect(detail(evaluateAttestation(input({ contextBlock: null })))).toBe('not_looked_up');
    expect(detail(evaluateAttestation(input({ contextBlock: ctx({ hash: 'd'.repeat(64) }) })))).toBe(
      'hash_mismatch',
    );
    expect(detail(evaluateAttestation(input({ contextBlock: ctx({ found: false, slotTime: null }) })))).toBe(
      'unknown_block',
    );
    expect(detail(evaluateAttestation(input({ contextBlock: ctx({ finalized: false }) })))).toBe(
      'not_finalized',
    );
    expect(
      detail(evaluateAttestation(input({ contextBlock: ctx({ slotTime: '2026-12-03T12:00:00.001Z' }) }))),
    ).toBe('after_pinned');
    const unknown = evaluateAttestation(input({ contextBlock: ctx({ found: false, slotTime: null }) }));
    expect(unknown.checks.find((c) => c.name === 'freshness')?.result).toBe('skip');
  });
  it('freshness: exactly the maximum age passes, one millisecond over fails, by the two slot times', () => {
    const at = (ageMs: number) =>
      evaluateAttestation(
        input({ contextBlock: ctx({ slotTime: new Date(Date.parse(PINNED) - ageMs).toISOString() }) }),
      );
    expect(failures(at(3_600_000))).toEqual([]);
    expect(failures(at(3_600_001))).toEqual(['freshness']);
    expect(failures(at(0))).toEqual([]);
  });
  it('statements: each required one has its own check, named by its type', () => {
    const d = evaluateAttestation(
      input({
        proof: proof({
          statements: [{ type: 'AttributeInSet', attributeTag: 'countryOfResidence', set: ['US'] }],
        }),
      }),
    );
    expect(failures(d)).toEqual(['statement:minAge', 'statement:idNotExpired', 'statement:countryIn']);
    expect(d.checks.find((c) => c.name === 'statement:minAge')?.detail).toBe('missing');
    expect(d.checks.find((c) => c.name === 'statement:countryIn')?.detail).toBe('bound');
  });
  it('the pinned date moves the statement bounds and nothing else does', () => {
    // the same facts, a pinned block a day later (and a context block 30 minutes before it): the document's lower bound is now yesterday
    const later = '2026-12-04T12:00:00.000Z';
    const d = evaluateAttestation(
      input({ pinnedSlotTime: later, contextBlock: ctx({ slotTime: '2026-12-04T11:30:00.000Z' }) }),
    );
    expect(failures(d)).toEqual(['statement:idNotExpired']);
  });
  it('the first failure is the detail of a refusal, in the order of the checks', () => {
    const d = evaluateAttestation(input({ proof: proof({ status: 'Expired', account: 'x'.repeat(50) }) }));
    expect(firstFailure(d)).toBe('status');
    for (const name of ATTESTATION_FAILURES)
      expect(name).toMatch(
        /^(hash|proof|status|owner|nonce|context|freshness|statement:(minAge|idNotExpired|countryIn))$/,
      );
  });
});

describe('applying the policy to an accepted verdict', () => {
  const d = (status: AttestationDecoded['status'], failed = 'hash'): AttestationDecoded => ({
    status,
    presentationSha256: null,
    statements: [],
    credential: null,
    contextBlock: null,
    checks: status === 'invalid' ? [{ name: failed, result: 'fail', detail: 'mismatch' }] : [],
  });
  const apply = (mode: 'record' | 'require', attestation: AttestationDecoded, verdict: VerdictV2 = ACCEPT) =>
    applyAttestation({ verdict, decoded: decodedV2(), mode, attestation });

  it('record never refuses, whatever the attestation says, and writes it down', () => {
    for (const s of ['absent', 'invalid', 'valid'] as const) {
      const out = apply('record', d(s));
      expect(out.verdict).toEqual(ACCEPT);
      expect(out.decoded.attestation?.status).toBe(s);
    }
  });
  it('require accepts only a valid attestation', () => {
    expect(apply('require', d('valid')).verdict).toEqual(ACCEPT);
    expect(apply('require', d('absent')).verdict).toEqual({
      decision: 'refuse',
      reason: 'attestation_required',
    });
    expect(apply('require', d('invalid')).verdict).toEqual({
      decision: 'refuse',
      reason: 'attestation_invalid',
      detail: 'hash',
    });
  });
  it('the refusal names the first failed check', () => {
    expect(apply('require', d('invalid', 'statement:minAge')).verdict).toMatchObject({
      detail: 'statement:minAge',
    });
  });
  it('never turns a refusal into an accept', () => {
    const refuse: VerdictV2 = { decision: 'refuse', reason: 'owner_mismatch' };
    for (const mode of ['record', 'require'] as const)
      for (const s of ['absent', 'invalid', 'valid'] as const)
        expect(apply(mode, d(s), refuse).verdict).toEqual(refuse);
  });
});

describe('finding the presentation reference in the payment', () => {
  const KEY = 'allegedly-autonomous';
  const H = sha('p');
  it('is the attestation field beside info, inside the extension, and only a hash', () => {
    expect(
      presentationRefOf({ extensions: { [KEY]: { info: {}, schema: {}, attestation: { sha256: H } } } }, KEY),
    ).toBe(H);
  });
  it.each([
    ['no extensions', {}],
    ['another extension', { extensions: { other: { attestation: { sha256: H } } } }],
    ['the field inside info', { extensions: { [KEY]: { info: { attestation: { sha256: H } } } } }],
    ['a null reference', { extensions: { [KEY]: { attestation: null } } }],
    ['the presentation itself, not a hash', { extensions: { [KEY]: { attestation: { a: 1 } } } }],
    ['a hash with other fields beside it', { extensions: { [KEY]: { attestation: { sha256: H, x: 1 } } } }],
    ['an upper-case hash', { extensions: { [KEY]: { attestation: { sha256: H.toUpperCase() } } } }],
    ['a short hash', { extensions: { [KEY]: { attestation: { sha256: H.slice(1) } } } }],
    ['a bare string', { extensions: { [KEY]: { attestation: H } } }],
    ['extensions as an array', { extensions: [] }],
    ['a payload that is not an object', 'x'],
    ['null', null],
  ])('finds nothing in %s', (_n, payload) => {
    expect(presentationRefOf(payload, KEY)).toBeNull();
  });
});
