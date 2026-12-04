// F3: the closed sets of the MCP server are core's own arrays, not copies. This checks that (1) each set is exactly the array core defines,
// (2) every reason, detail code, status and classification that real receipts and recorded verdicts hold is in the set (so none of them
// prints "(not shown)" in a summary or comes back wrapped as a code), and (3) provenance.ts holds no hand-written copy of a reason.
// The compiler already fails when a reason is added to the VerdictV2 union and not to VERDICT_REASONS_V2 (types-v2.ts), and the types of the
// other sets are derived from the arrays, so a code cannot be added to a type without being in its array.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ATTESTATION_CHECK_DETAILS,
  ATTESTATION_FAILURES,
  CHAIN_READ_FAILURE_DETAILS,
  CONTEXT_CLASSIFICATIONS,
  MANDATE_STATUSES,
  PAYEE_REASONS as CORE_PAYEE_REASONS,
  PRECHECK_DETAILS,
  RATE_LIMIT_DETAILS,
  TOKEN_INVALID_DETAILS,
  UNSUPPORTED_SIGNATURE_DETAILS,
  VERDICT_REASONS_V2,
} from '@allegedly-autonomous/core';
import { DETAIL_CODES, PAYEE_REASONS, VERDICT_REASONS } from '../src/provenance.js';
import { inSet } from '../src/untrusted.js';
import { FIXTURES } from './support/scenarios.js';

const sameMembers = (set: ReadonlySet<string>, array: readonly string[]): boolean =>
  set.size === array.length && array.every((x) => set.has(x));

describe("the MCP sets are core's arrays", () => {
  it('each set has exactly the members of the array core defines, and no array repeats a member', () => {
    expect(sameMembers(VERDICT_REASONS, VERDICT_REASONS_V2)).toBe(true);
    expect(sameMembers(PAYEE_REASONS, CORE_PAYEE_REASONS)).toBe(true);
    expect(
      sameMembers(DETAIL_CODES, [
        ...new Set([
          ...PRECHECK_DETAILS,
          ...UNSUPPORTED_SIGNATURE_DETAILS,
          ...CHAIN_READ_FAILURE_DETAILS,
          ...RATE_LIMIT_DETAILS,
          ...TOKEN_INVALID_DETAILS,
          ...ATTESTATION_FAILURES,
        ]),
      ]),
    ).toBe(true);
    for (const array of [
      VERDICT_REASONS_V2,
      CORE_PAYEE_REASONS,
      PRECHECK_DETAILS,
      ATTESTATION_CHECK_DETAILS,
      ATTESTATION_FAILURES,
    ])
      expect(new Set(array).size, 'a member is repeated').toBe(array.length);
  });

  it('every member prints as itself in a summary, and a word that is not a member prints as (not shown)', () => {
    for (const reason of VERDICT_REASONS_V2) expect(inSet(VERDICT_REASONS, reason)).toBe(reason);
    for (const reason of CORE_PAYEE_REASONS) expect(inSet(PAYEE_REASONS, reason)).toBe(reason);
    expect(inSet(VERDICT_REASONS, 'a_reason_that_core_does_not_have')).toBe('(not shown)');
  });

  it('provenance.ts holds no hand-written copy of a reason or a detail code: it imports them', () => {
    const source = readFileSync(resolve(FIXTURES, '../../../mcp/src/provenance.ts'), 'utf8');
    const quoted = [
      ...VERDICT_REASONS_V2,
      ...CORE_PAYEE_REASONS,
      ...PRECHECK_DETAILS,
      ...CHAIN_READ_FAILURE_DETAILS,
      ...ATTESTATION_FAILURES,
    ]
      // a few words are also ordinary values elsewhere in the file (an agent wallet via, a read name, a check name)
      .filter(
        (word) =>
          ![
            'network',
            'accountable',
            'hash',
            'proof',
            'status',
            'owner',
            'nonce',
            'context',
            'freshness',
            'expired',
            'client',
            'payer',
          ].includes(word),
      );
    const copies = quoted.filter((word) => new RegExp(`'${word}'`).test(source));
    expect(copies).toEqual([]);
  });
});

describe('every code in real data is in the set', () => {
  interface Body {
    verdict?: { decision?: string; reason?: string; detail?: unknown };
    decoded?: {
      mandate?: { status?: string };
      attestation?: { checks?: { name: string; detail?: string }[] };
    } | null;
    context?: { classification?: string };
  }
  const bodies: { name: string; body: Body }[] = [];
  const vectors = JSON.parse(
    readFileSync(resolve(FIXTURES, '../../../../spec/vectors/receipt-v2.vectors.json'), 'utf8'),
  ) as { vectors: { name: string; body: Body }[] };
  for (const v of vectors.vectors) bodies.push({ name: `vector ${v.name}`, body: v.body });
  for (const dir of ['live-gate-receipts', 'live-native-rail'])
    for (const file of readdirSync(resolve(FIXTURES, dir)).filter((f) => f.endsWith('.json'))) {
      const doc = JSON.parse(readFileSync(resolve(FIXTURES, dir, file), 'utf8')) as {
        receipt?: { body?: Body };
      };
      if (doc.receipt?.body !== undefined) bodies.push({ name: `${dir}/${file}`, body: doc.receipt.body });
    }
  for (const dir of ['recorded-ns', 'recorded'])
    for (const file of readdirSync(resolve(FIXTURES, dir)).filter((f) => f.endsWith('.json'))) {
      const doc = JSON.parse(readFileSync(resolve(FIXTURES, dir, file), 'utf8')) as { expectReason?: string };
      if (doc.expectReason !== undefined)
        bodies.push({ name: `${dir}/${file}`, body: { verdict: { reason: doc.expectReason } } });
    }

  it('there is data to check: receipts of every kind', () => {
    // exactly what there is: 33 vectors, 17 + 9 live receipts, 12 recorded namespace cases and 12 recorded cases. A missing one fails.
    const from = (prefix: string): number => bodies.filter((b) => b.name.startsWith(prefix)).length;
    expect([
      from('vector '),
      from('live-gate-receipts/'),
      from('live-native-rail/'),
      from('recorded-ns/'),
      from('recorded/'),
    ]).toEqual([33, 17, 9, 12, 12]);
    expect(bodies).toHaveLength(83);
    // and the reasons they hold are not a handful: 16 distinct reasons across them today (observed, not derived)
    expect(new Set(bodies.map((b) => b.body.verdict?.reason)).size).toBe(16);
  });

  it('every verdict reason and detail, mandate status, classification and attestation check detail is a member', () => {
    const outside: string[] = [];
    for (const { name, body } of bodies) {
      const verdict = body.verdict;
      if (verdict?.reason !== undefined && !VERDICT_REASONS.has(verdict.reason))
        outside.push(`${name}: reason ${verdict.reason}`);
      if (typeof verdict?.detail === 'string' && !DETAIL_CODES.has(verdict.detail))
        outside.push(`${name}: detail ${verdict.detail}`);
      const mandate = body.decoded?.mandate?.status;
      if (mandate !== undefined && !(MANDATE_STATUSES as readonly string[]).includes(mandate))
        outside.push(`${name}: mandate ${mandate}`);
      const classification = body.context?.classification;
      if (
        classification !== undefined &&
        !(CONTEXT_CLASSIFICATIONS as readonly string[]).includes(classification)
      )
        outside.push(`${name}: classification ${classification}`);
      for (const check of body.decoded?.attestation?.checks ?? [])
        if (
          check.detail !== undefined &&
          !(ATTESTATION_CHECK_DETAILS as readonly string[]).includes(check.detail)
        )
          outside.push(`${name}: attestation check detail ${check.detail}`);
    }
    expect(outside).toEqual([]);
  });
});
