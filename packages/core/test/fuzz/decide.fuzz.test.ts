import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decideV2, type NamespaceView } from '../../src/decide-v2.js';
import type { AgentRecordExt, KeyRecord } from '../../src/registry.js';
import { announce, fuzz } from '../support/fuzz.js';

announce('decide.fuzz');

// Three owners, so that views often share an owner and often do not.
const OWNERS = [
  '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann',
  '3tYL6gbwkyr5D3DhLuJKgxXTFqnjf7NrbEFtw9o1r3qhjV8gZ8',
  '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR',
];
const NAMESPACES = ['eip155:84532', 'eip155', 'eip155:1', 'eip155:8453', 'eip155:10', 'eip155:137'];

const owner = fc.constantFrom(...OWNERS);
const status = fc.constantFrom<'Active' | 'Revoked'>('Active', 'Revoked');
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
const views: fc.Arbitrary<NamespaceView[]> = fc
  .shuffledSubarray(NAMESPACES, { minLength: 1, maxLength: 6 })
  .chain((namespaces) =>
    fc.tuple(
      ...namespaces.map((namespace, i) =>
        fc.record({ namespace: fc.constant(namespace), key, agent: agentFor(i) }),
      ),
    ),
  )
  .map((list) => list as NamespaceView[]);

const decide = (v: NamespaceView[], pin?: { expectedOwner?: string }) =>
  decideV2({ views: v, policy: pin === undefined ? {} : { pin } });

/** The accountable pair a view holds, if any. */
const accountable = (v: NamespaceView): boolean =>
  v.key !== null &&
  v.key.status === 'Active' &&
  v.agent !== null &&
  v.agent.status === 'Active' &&
  v.agent.owner === v.key.owner;

/** The conflict rule, stated on its own: two key records of different owners, one of them Active. */
const hasConflict = (v: NamespaceView[]): boolean => {
  const keyed = v.filter((x) => x.key !== null);
  return new Set(keyed.map((x) => x.key!.owner)).size > 1 && keyed.some((x) => x.key!.status === 'Active');
};

describe('decideV2, over random views of 1 to 6 namespaces', () => {
  it('invariant 1: it accepts only with an Active key and an Active agent of the same owner, and it selects that pair', () => {
    fc.assert(
      fc.property(views, (v) => {
        const d = decide(v);
        if (d.verdict.decision === 'accept') {
          const pair = v.find((x) => x.namespace === d.decoded.selected?.namespace);
          expect(pair).toBeDefined();
          expect(accountable(pair!)).toBe(true);
          expect(d.decoded.selected?.keyOwner).toBe(pair!.key!.owner);
          expect(d.decoded.selected?.keyOwner).toBe(pair!.agent!.owner);
          expect(d.decoded.selected?.tokenId).toBe(pair!.agent!.tokenId);
        } else {
          expect(d.decoded.selected === null || d.verdict.reason === 'pin_mismatch').toBe(true);
        }
      }),
      fuzz(400),
    );
  });

  it('invariant 1, the other way: with no accountable pair anywhere it never accepts', () => {
    fc.assert(
      fc.property(views, (v) => {
        if (!v.some(accountable)) expect(decide(v).verdict.decision).toBe('refuse');
      }),
      fuzz(400),
    );
  });

  it('invariant 3: different owners across the accepted namespaces always refuse binding_conflict, whatever else holds', () => {
    fc.assert(
      fc.property(views, (v) => {
        const d = decide(v);
        if (hasConflict(v)) {
          expect(d.verdict).toMatchObject({ decision: 'refuse', reason: 'binding_conflict' });
          expect(d.decoded.selected).toBeNull();
          const detail = (d.verdict as { detail: { records: { namespace: string; owner: string }[] } })
            .detail;
          // the detail names every namespace that holds a key record, with its owner
          expect(detail.records.map((r) => r.namespace)).toEqual(
            v.filter((x) => x.key !== null).map((x) => x.namespace),
          );
        } else {
          expect(d.verdict.reason).not.toBe('binding_conflict');
        }
      }),
      fuzz(500),
    );
  });

  it('a conflict needs an Active record: if every key record is Revoked, different owners are not a conflict', () => {
    fc.assert(
      fc.property(views, (v) => {
        const revoked = v.map((x) =>
          x.key === null ? x : { ...x, key: { ...x.key, status: 'Revoked' as const } },
        );
        expect(decide(revoked).verdict.reason).not.toBe('binding_conflict');
      }),
      fuzz(200),
    );
  });

  it('invariant 4: the verdict does not depend on the order of the policy list, only the reported namespace may', () => {
    fc.assert(
      fc.property(views, fc.nat(), (v, salt) => {
        const first = decide(v);
        // a deterministic permutation from the salt: rotate, then reverse
        const rotated = [...v.slice(salt % v.length), ...v.slice(0, salt % v.length)];
        const permuted = salt % 2 === 0 ? rotated : [...rotated].reverse();
        const second = decide(permuted);
        expect(second.verdict.decision).toBe(first.verdict.decision);
        expect(second.verdict.reason).toBe(first.verdict.reason);
        // the accountable owner is the same too (two qualifying pairs always share the owner, or it is a conflict)
        expect(second.decoded.selected?.keyOwner ?? null).toBe(first.decoded.selected?.keyOwner ?? null);
        // the matches follow the order given
        expect(second.decoded.matches.map((m) => m.namespace)).toEqual(permuted.map((x) => x.namespace));
      }),
      fuzz(500),
    );
  });

  it('the order does not matter with an owner pin either', () => {
    fc.assert(
      fc.property(views, owner, (v, pinned) => {
        const a = decide(v, { expectedOwner: pinned });
        const b = decide([...v].reverse(), { expectedOwner: pinned });
        expect(b.verdict.decision).toBe(a.verdict.decision);
        expect(b.verdict.reason).toBe(a.verdict.reason);
      }),
      fuzz(300),
    );
  });

  it('with no conflict and no accountable pair the reason is the existing one, found independently here', () => {
    fc.assert(
      fc.property(views, (v) => {
        if (hasConflict(v) || v.some(accountable)) return;
        const keyed = v.filter((x) => x.key !== null);
        const activeKeys = keyed.filter((x) => x.key!.status === 'Active');
        const mismatch = activeKeys.some(
          (x) => x.agent !== null && x.agent.status === 'Active' && x.agent.owner !== x.key!.owner,
        );
        const expected =
          keyed.length === 0
            ? 'key_not_bound'
            : activeKeys.length === 0
              ? 'key_revoked'
              : mismatch
                ? 'owner_mismatch'
                : 'key_bound_no_active_agent';
        expect(decide(v).verdict).toEqual({ decision: 'refuse', reason: expected });
      }),
      fuzz(500),
    );
  });

  it('a pin only narrows: it never turns a refusal into an accept', () => {
    fc.assert(
      fc.property(views, owner, (v, pinned) => {
        const without = decide(v);
        const withPin = decide(v, { expectedOwner: pinned });
        if (without.verdict.decision === 'refuse') expect(withPin.verdict.decision).toBe('refuse');
        if (withPin.verdict.decision === 'accept') expect(without.verdict.decision).toBe('accept');
      }),
      fuzz(300),
    );
  });

  it('it never throws, and always lists one match per view', () => {
    fc.assert(
      fc.property(views, (v) => {
        expect(decide(v).decoded.matches).toHaveLength(v.length);
      }),
      fuzz(200),
    );
  });
});

describe('decideV2 with a continued pin: continuity never crosses owners', () => {
  const PREVIOUS = `0x${'ab'.repeat(20)}`;
  const continued = (v: NamespaceView[], pinned: string) =>
    decideV2({ views: v, policy: { pin: { expectedOwner: pinned, continuedFrom: PREVIOUS } } });

  it('the invariant: a continued pin accepts only when the owner it carries is the owner of the selected pair', () => {
    fc.assert(
      fc.property(views, owner, (v, pinned) => {
        const d = continued(v, pinned);
        if (d.pin.result === 'continued') {
          expect(d.verdict.decision).toBe('accept');
          expect(d.decoded.selected?.keyOwner).toBe(pinned);
          expect(d.pin).toEqual({ result: 'continued', previousSigner: PREVIOUS });
        }
        if (d.verdict.decision === 'accept') expect(d.pin.result).toBe('continued');
      }),
      fuzz(600),
    );
  });

  it('a different owner is always pin_mismatch on the owner field, never a continuation', () => {
    fc.assert(
      fc.property(views, owner, (v, pinned) => {
        const plain = decideV2({ views: v, policy: {} });
        if (plain.verdict.decision !== 'accept' || plain.decoded.selected?.keyOwner === pinned) return;
        const d = continued(v, pinned);
        expect(d.verdict).toMatchObject({
          decision: 'refuse',
          reason: 'pin_mismatch',
          detail: { field: 'owner' },
        });
        expect(d.pin.result).toBe('fail');
      }),
      fuzz(600),
    );
  });

  it('it decides exactly like a plain owner pin, apart from the name of the pass result', () => {
    fc.assert(
      fc.property(views, owner, (v, pinned) => {
        const withContinuity = continued(v, pinned);
        const plain = decideV2({ views: v, policy: { pin: { expectedOwner: pinned } } });
        expect(withContinuity.verdict).toEqual(plain.verdict);
        expect(withContinuity.decoded).toEqual(plain.decoded);
        if (plain.pin.result === 'pass') expect(withContinuity.pin.result).toBe('continued');
        else expect(withContinuity.pin).toEqual(plain.pin);
      }),
      fuzz(400),
    );
  });

  it('continuedFrom without an owner to carry is refused, never accepted', () => {
    fc.assert(
      fc.property(views, (v) => {
        const d = decideV2({ views: v, policy: { pin: { continuedFrom: PREVIOUS } } });
        if (d.decoded.selected !== null) expect(d.verdict.decision).toBe('refuse');
        expect(d.pin.result).not.toBe('continued');
      }),
      fuzz(200),
    );
  });
});
