import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyAttestation,
  attestationNonce,
  checkStatement,
  evaluateAttestation,
  firstFailure,
  formatAnchor,
  latestBirthForAge,
  parseAnchor,
  presentationSha256,
  ymdOfUnix,
  type AttestationDecoded,
  type AttestationInput,
  type PresentedStatement,
  type ProofFacts,
  type StatementRequirement,
} from '../../src/attestation.js';
import { badgeShort } from '../../src/token-address.js';
import type { DecodedV2, VerdictV2 } from '../../src/types-v2.js';
import { announce, fuzz } from '../support/fuzz.js';

announce('attestation.fuzz');
const SPEC_DIR = resolve(__dirname, '../../../../spec');

// ---------------------------------------------------------------------------------------------------------------------
// generators

const unix = fc.integer({ min: Date.UTC(1990, 0, 1) / 1000, max: Date.UTC(2080, 0, 1) / 1000 });
const ymd = unix.map(ymdOfUnix);
const junkDate = fc.oneof(
  ymd,
  ymd,
  fc.constantFrom('20260230', '2026-12-03', '', 'soon', '20261301', '99991231', '19000101'),
);
const country = fc.constantFrom('DE', 'DK', 'FR', 'TR', 'US', 'SE');
const tag = fc.constantFrom('dob', 'idDocExpiresAt', 'countryOfResidence', 'nationality');
const range: fc.Arbitrary<PresentedStatement> = fc.record({
  type: fc.constant('AttributeInRange' as const),
  attributeTag: tag,
  lower: junkDate,
  upper: junkDate,
});
const set: fc.Arbitrary<PresentedStatement> = fc.record({
  type: fc.constant('AttributeInSet' as const),
  attributeTag: tag,
  set: fc.array(country, { maxLength: 4 }),
});
const statements = fc.array(fc.oneof(range, set), { maxLength: 6 });
const requirement: fc.Arbitrary<StatementRequirement> = fc.oneof(
  fc.integer({ min: 1, max: 100 }).map((years): StatementRequirement => ({ type: 'minAge', years })),
  fc.constant<StatementRequirement>({ type: 'idNotExpired' }),
  fc
    .uniqueArray(country, { minLength: 1, maxLength: 4 })
    .map((countries): StatementRequirement => ({ type: 'countryIn', countries })),
);

describe('the pure attestation rules agree with a separate Python implementation', () => {
  const OPS = 300;
  it(`on ${OPS * 5} anchors, nonces, token addresses, birth cut-offs and statement bounds, from the fixed seed`, () => {
    const hash = fc.stringMatching(/^[0-9a-f]{64}$/);
    const anchorText = fc.oneof(
      hash.map(formatAnchor),
      hash.map((h) => `v=1;sha256=${h.toUpperCase()}`),
      hash.map((h) => ` v=1;sha256=${h}`),
      hash.map((h) => `v=1;sha256=${h}\n`),
      hash.map((h) => `v=2;sha256=${h}`),
      fc.string({ maxLength: 90 }),
    );
    const uint = fc.integer({ min: 0, max: 2 ** 40 });
    const items = [
      ...fc
        .sample(anchorText, { numRuns: OPS, seed: 11 })
        .map((text) => ({ kind: 'attestation', op: 'anchor', text })),
      ...fc
        .sample(
          fc.record({ tokenAddress: fc.string({ maxLength: 60 }), owner: fc.string({ maxLength: 60 }) }),
          { numRuns: OPS, seed: 12 },
        )
        .map((i) => ({ kind: 'attestation', op: 'nonce', ...i })),
      ...fc
        .sample(fc.record({ index: uint, subindex: uint, tokenId: fc.stringMatching(/^[0-9a-f]{16}$/) }), {
          numRuns: OPS,
          seed: 13,
        })
        .map((i) => ({ kind: 'attestation', op: 'token', ...i })),
      ...fc
        .sample(fc.record({ ymd: junkDate, years: fc.integer({ min: 1, max: 150 }) }), {
          numRuns: OPS,
          seed: 14,
        })
        .map((i) => ({ kind: 'attestation', op: 'birth', ...i })),
      ...fc
        .sample(fc.record({ requirement, statements, pinnedYmd: ymd }), { numRuns: OPS, seed: 15 })
        .map((i) => ({ kind: 'attestation', op: 'statement', ...i })),
    ];
    const dir = mkdtempSync(join(tmpdir(), 'allegedly-attestation-differential-'));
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
    const disagreements: unknown[] = [];
    items.forEach((item, i) => {
      let ts: Record<string, unknown>;
      if (item.op === 'anchor') ts = { sha256: parseAnchor((item as { text: string }).text) };
      else if (item.op === 'nonce')
        ts = {
          nonce: attestationNonce(
            (item as { tokenAddress: string }).tokenAddress,
            (item as { owner: string }).owner,
          ),
        };
      else if (item.op === 'token') {
        const t = item as unknown as { index: number; subindex: number; tokenId: string };
        ts = {
          address: badgeShort(
            {
              keyRegistry: { index: '1', subindex: '0' },
              agentRegistry: { index: String(t.index), subindex: String(t.subindex) },
            },
            t.tokenId,
          ),
        };
      } else if (item.op === 'birth') {
        const b = item as unknown as { ymd: string; years: number };
        ts = { cutoff: latestBirthForAge(b.ymd, b.years) };
      } else {
        const s = item as unknown as {
          requirement: StatementRequirement;
          statements: PresentedStatement[];
          pinnedYmd: string;
        };
        const r = checkStatement(s.requirement, s.statements, s.pinnedYmd);
        ts = { ok: r.ok, detail: r.ok ? null : r.detail };
      }
      if (JSON.stringify(ts) !== JSON.stringify(python[i]))
        disagreements.push({ item, typescript: ts, python: python[i] });
    });
    expect(disagreements.slice(0, 3)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// invariants of the evaluation, over random facts

const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const OTHER = '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann';
const TOKEN = 'TokenAddressForTheProperties';
const NONCE = attestationNonce(TOKEN, OWNER);
const PRESENTATION = { p: 1 };
const PINNED_MS = Date.UTC(2026, 11, 3, 12, 0, 0);

const proofFacts: fc.Arbitrary<ProofFacts> = fc.record({
  verified: fc.boolean(),
  credId: fc.constant('a'.repeat(96)),
  account: fc.constantFrom<string | null>(OWNER, OTHER, null),
  status: fc.constantFrom<ProofFacts['status']>('Active', 'NotActivated', 'Expired', null),
  nonce: fc.constantFrom<string | null>(NONCE, attestationNonce('x', OWNER), null),
  resourceId: fc.constantFrom<string | null>(TOKEN, 'other', null),
  contextBlockHash: fc.constant('c'.repeat(64)),
  statements,
}) as fc.Arbitrary<ProofFacts>;
const contextFacts = fc.record({
  hash: fc.constantFrom('c'.repeat(64), 'd'.repeat(64)),
  found: fc.boolean(),
  finalized: fc.boolean(),
  ageMs: fc.integer({ min: -5_000, max: 10_000_000 }),
});
const requirements = fc.record({
  maxAgeSeconds: fc.integer({ min: 1, max: 20_000 }),
  statements: fc.uniqueArray(requirement, { minLength: 1, maxLength: 3, selector: (r) => r.type }),
});
const inputs: fc.Arbitrary<AttestationInput> = fc
  .record({
    requirement: requirements,
    present: fc.boolean(),
    anchored: fc.boolean(),
    proof: fc.option(proofFacts, { nil: null }),
    ctx: fc.option(contextFacts, { nil: null }),
  })
  .map(({ requirement: r, present, anchored, proof, ctx }) => ({
    requirement: r,
    presentation: present ? PRESENTATION : null,
    anchor: anchored ? formatAnchor(presentationSha256(PRESENTATION)) : formatAnchor('0'.repeat(64)),
    expected: { nonce: NONCE, resourceId: TOKEN, owner: OWNER },
    pinnedSlotTime: new Date(PINNED_MS).toISOString(),
    proof,
    contextBlock:
      ctx === null
        ? null
        : {
            hash: ctx.hash,
            found: ctx.found,
            finalized: ctx.finalized,
            slotTime: ctx.found ? new Date(PINNED_MS - ctx.ageMs).toISOString() : null,
          },
  }));

const ACCEPT: VerdictV2 = { decision: 'accept', reason: 'accountable' };
const decodedV2 = (): DecodedV2 => ({
  matches: [],
  selected: null,
  agentUri: null,
  metadataHash: null,
  agentWallet: null,
  agentWalletIsOwner: null,
});
const apply = (mode: 'record' | 'require', a: AttestationDecoded, verdict: VerdictV2 = ACCEPT) =>
  applyAttestation({ verdict, decoded: decodedV2(), mode, attestation: a });
const failedNames = (a: AttestationDecoded): string[] =>
  a.checks.filter((c) => c.result === 'fail').map((c) => c.name);

describe('invariants of an owner attestation, over random facts', () => {
  it('"record" never refuses, and "require" never accepts an attestation that is not valid', () => {
    fc.assert(
      fc.property(inputs, (input) => {
        const a = evaluateAttestation(input);
        expect(apply('record', a).verdict).toEqual(ACCEPT);
        const required = apply('require', a).verdict;
        expect(required.decision === 'accept').toBe(a.status === 'valid');
        if (a.status === 'absent')
          expect(required).toEqual({ decision: 'refuse', reason: 'attestation_required' });
        if (a.status === 'invalid')
          expect(required).toEqual({
            decision: 'refuse',
            reason: 'attestation_invalid',
            detail: firstFailure(a),
          });
      }),
      fuzz(1500),
    );
  });

  it('valid means every check passed, and invalid means one failed, whatever the facts', () => {
    fc.assert(
      fc.property(inputs, (input) => {
        const a = evaluateAttestation(input);
        if (a.status === 'valid') expect(a.checks.every((c) => c.result === 'pass')).toBe(true);
        if (a.status === 'invalid') expect(failedNames(a).length).toBeGreaterThan(0);
        if (a.status === 'absent') expect(a.checks).toEqual([]);
        expect(a.status === 'absent').toBe(input.presentation === null);
      }),
      fuzz(1500),
    );
  });

  it("is never valid for a credential that is not the owner's, not Active, or with the wrong nonce or resource", () => {
    fc.assert(
      fc.property(inputs, (input) => {
        const a = evaluateAttestation(input);
        if (a.status !== 'valid') return;
        expect(input.proof?.verified).toBe(true);
        expect(input.proof?.account).toBe(OWNER);
        expect(input.proof?.status).toBe('Active');
        expect(input.proof?.nonce).toBe(NONCE);
        expect(input.proof?.resourceId).toBe(TOKEN);
        expect(input.contextBlock?.found && input.contextBlock.finalized).toBe(true);
      }),
      fuzz(3000),
    );
  });

  it('is never valid unless the presentation hashes to the anchor', () => {
    fc.assert(
      fc.property(inputs, fc.stringMatching(/^[0-9a-f]{64}$/), (input, other) => {
        fc.pre(other !== presentationSha256(PRESENTATION));
        const swapped: AttestationInput = {
          ...input,
          presentation: PRESENTATION,
          anchor: formatAnchor(other),
        };
        const a = evaluateAttestation(swapped);
        expect(a.status).toBe('invalid');
        expect(failedNames(a)).toEqual(['hash']);
        expect(a.checks.slice(1).every((c) => c.result === 'skip')).toBe(true);
      }),
      fuzz(300),
    );
  });

  it("judges freshness by the two blocks' slot times alone: moving both by the same time changes nothing", () => {
    fc.assert(
      fc.property(inputs, fc.integer({ min: -3_000_000_000, max: 3_000_000_000 }), (input, shift) => {
        fc.pre(input.contextBlock !== null && input.contextBlock.slotTime !== null);
        const move = (iso: string): string => new Date(Date.parse(iso) + shift).toISOString();
        const moved: AttestationInput = {
          ...input,
          pinnedSlotTime: move(input.pinnedSlotTime),
          contextBlock: { ...input.contextBlock!, slotTime: move(input.contextBlock!.slotTime!) },
        };
        const pick = (a: AttestationDecoded, name: string) => a.checks.find((c) => c.name === name);
        const before = evaluateAttestation(input);
        const after = evaluateAttestation(moved);
        expect(pick(after, 'freshness')).toEqual(pick(before, 'freshness'));
        expect(pick(after, 'context')).toEqual(pick(before, 'context'));
        expect(after.contextBlock?.ageSeconds).toBe(before.contextBlock?.ageSeconds);
      }),
      fuzz(1000),
    );
  });

  it("judges the statement bounds by the pinned block's date alone, not by when the context block was made", () => {
    fc.assert(
      fc.property(inputs, fc.integer({ min: 0, max: 5_000_000 }), (input, extra) => {
        // move the context block earlier by `extra` ms, which changes freshness and nothing about the date bound
        fc.pre(
          input.contextBlock !== null &&
            input.contextBlock.slotTime !== null &&
            input.proof?.verified === true,
        );
        const older: AttestationInput = {
          ...input,
          contextBlock: {
            ...input.contextBlock!,
            slotTime: new Date(Date.parse(input.contextBlock!.slotTime!) - extra).toISOString(),
          },
        };
        const names = input.requirement.statements.map((s) => `statement:${s.type}`);
        const a = evaluateAttestation(input);
        const b = evaluateAttestation(older);
        for (const n of names)
          expect(b.checks.find((c) => c.name === n)).toEqual(a.checks.find((c) => c.name === n));
      }),
      fuzz(1000),
    );
  });

  it('is a function of its input alone', () => {
    fc.assert(
      fc.property(inputs, (input) => {
        expect(evaluateAttestation(input)).toEqual(
          evaluateAttestation(JSON.parse(JSON.stringify(input)) as AttestationInput),
        );
      }),
      fuzz(500),
    );
  });

  it('never turns a refusal into an accept, in either mode', () => {
    fc.assert(
      fc.property(inputs, (input) => {
        const refusal: VerdictV2 = { decision: 'refuse', reason: 'owner_mismatch' };
        const a = evaluateAttestation(input);
        expect(apply('record', a, refusal).verdict).toEqual(refusal);
        expect(apply('require', a, refusal).verdict).toEqual(refusal);
      }),
      fuzz(300),
    );
  });
});
