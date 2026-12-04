import { describe, expect, it } from 'vitest';
import { decideV2, referenceOwnerV2, type NamespaceView } from '../src/decide-v2.js';
import { DEFAULT_POLICY } from '../src/policy.js';
import { decide } from '../src/resolver.js';
import type { AgentRecordExt, KeyRecord } from '../src/registry.js';

// Owners are real account addresses from the first testnet investigation, used as plain values.
const A = '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann';
const B = '3tYL6gbwkyr5D3DhLuJKgxXTFqnjf7NrbEFtw9o1r3qhjV8gZ8';
const NS84532 = 'eip155:84532';
const NS1 = 'eip155:1';
const LEGACY = 'eip155';

const key = (owner: string, status: 'Active' | 'Revoked' = 'Active'): KeyRecord => ({ owner, status });
const agent = (
  owner: string,
  tokenId: string,
  status: 'Active' | 'Revoked' = 'Active',
  extra: Partial<AgentRecordExt> = {},
): AgentRecordExt => ({
  tokenId,
  owner,
  status,
  agentWallet: owner,
  hasExternalReference: true,
  revocationReason: null,
  revokedAt: null,
  agentUri: null,
  metadataHash: null,
  ...extra,
});
const view = (namespace: string, k: KeyRecord | null, a: AgentRecordExt | null): NamespaceView => ({
  namespace,
  key: k,
  agent: a,
});
const T1 = '7d06000000000000';
const T2 = '7e06000000000000';
const noPin = { pin: undefined };
const decide2 = (views: NamespaceView[], pin?: { expectedOwner?: string; expectedToken?: string }) =>
  decideV2({ views, policy: pin === undefined ? noPin : { pin } });

describe('conflict: the key names different owners under different namespaces', () => {
  it('refuses binding_conflict when both namespaces hold an Active key under different owners', () => {
    // the case produced live in the first investigation: the same key, bound by account A and by account B
    const d = decide2([view(NS84532, key(B), agent(B, T2)), view(LEGACY, key(A), agent(A, T1))]);
    expect(d.verdict).toEqual({
      decision: 'refuse',
      reason: 'binding_conflict',
      detail: {
        records: [
          { namespace: NS84532, owner: B, status: 'Active' },
          { namespace: LEGACY, owner: A, status: 'Active' },
        ],
      },
    });
    expect(d.decoded.selected).toBeNull();
    expect(d.decoded.matches).toHaveLength(2);
    expect(d.pin).toEqual({ result: 'none' });
  });

  it('refuses binding_conflict when one of the two records is revoked, if the other is Active', () => {
    const d = decide2([view(NS84532, key(A, 'Revoked'), null), view(LEGACY, key(B), agent(B, T1))]);
    expect(d.verdict).toMatchObject({ decision: 'refuse', reason: 'binding_conflict' });
    expect(d.verdict).toHaveProperty('detail.records', [
      { namespace: NS84532, owner: A, status: 'Revoked' },
      { namespace: LEGACY, owner: B, status: 'Active' },
    ]);
  });

  it('names every namespace that holds a key record, including a third one under a third owner', () => {
    const C = '3uibpap4R3t1g81qsY2ebE4LTeSzHh2k7ZFMbrmTtnUDCZLDbc';
    const d = decide2([
      view(NS84532, key(A), null),
      view(NS1, key(C, 'Revoked'), null),
      view(LEGACY, key(B), null),
    ]);
    expect(d.verdict).toMatchObject({ reason: 'binding_conflict' });
    expect((d.verdict as { detail: { records: unknown[] } }).detail.records).toHaveLength(3);
  });

  it('is not a conflict when every record is revoked, whatever the owners', () => {
    const d = decide2([view(NS84532, key(A, 'Revoked'), null), view(LEGACY, key(B, 'Revoked'), null)]);
    expect(d.verdict).toEqual({ decision: 'refuse', reason: 'key_revoked' });
  });

  it('wins over an otherwise accountable namespace, and over a pin', () => {
    const d = decide2([view(NS84532, key(A), agent(A, T1)), view(LEGACY, key(B), null)], {
      expectedOwner: A,
    });
    expect(d.verdict).toMatchObject({ reason: 'binding_conflict' });
    expect(d.pin).toEqual({ result: 'none' });
  });
});

describe('same owner under several namespaces is never a conflict', () => {
  it('a key-only binding in the more specific namespace, the agent in the other: accepted with the one that has the agent', () => {
    // the demo migration after step 1: the key is bound under eip155:84532 as well, the agent still references the bare key
    const d = decide2([view(NS84532, key(A), null), view(LEGACY, key(A), agent(A, T1))]);
    expect(d.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(d.decoded.selected).toEqual({ namespace: LEGACY, keyOwner: A, tokenId: T1 });
    expect(d.decoded.matches.map((m) => [m.namespace, m.keyStatus, m.tokenId])).toEqual([
      [NS84532, 'Active', null],
      [LEGACY, 'Active', T1],
    ]);
  });

  it('a revoked legacy binding next to an Active one under the same owner: accepted with the Active one', () => {
    // the demo migration after step 3
    const d = decide2([view(NS84532, key(A), agent(A, T1)), view(LEGACY, key(A, 'Revoked'), null)]);
    expect(d.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(d.decoded.selected?.namespace).toBe(NS84532);
  });

  it('two agents with the same owner: the most specific namespace is matched, both are recorded', () => {
    const d = decide2([view(NS84532, key(A), agent(A, T1)), view(LEGACY, key(A), agent(A, T2))]);
    expect(d.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(d.decoded.selected).toEqual({ namespace: NS84532, keyOwner: A, tokenId: T1 });
    expect(d.decoded.matches.map((m) => m.tokenId)).toEqual([T1, T2]);
  });

  it('the matched namespace follows the policy order, and the verdict does not', () => {
    const views = [view(NS84532, key(A), agent(A, T1)), view(LEGACY, key(A), agent(A, T2))];
    const forward = decide2(views);
    const reversed = decide2([...views].reverse());
    expect(forward.verdict).toEqual(reversed.verdict);
    expect(forward.decoded.selected?.namespace).toBe(NS84532);
    expect(reversed.decoded.selected?.namespace).toBe(LEGACY);
  });

  it('an agent in a less specific namespace is used when the more specific one has a key but a revoked agent', () => {
    const d = decide2([view(NS84532, key(A), agent(A, T1, 'Revoked')), view(LEGACY, key(A), agent(A, T2))]);
    expect(d.decoded.selected).toEqual({ namespace: LEGACY, keyOwner: A, tokenId: T2 });
  });
});

describe('the existing reasons keep their meaning', () => {
  it('key_not_bound: no record under any namespace', () => {
    expect(decide2([view(NS84532, null, null), view(LEGACY, null, null)]).verdict).toEqual({
      decision: 'refuse',
      reason: 'key_not_bound',
    });
  });

  it('key_revoked: records exist, none Active', () => {
    expect(decide2([view(NS84532, null, null), view(LEGACY, key(A, 'Revoked'), null)]).verdict).toEqual({
      decision: 'refuse',
      reason: 'key_revoked',
    });
  });

  it.each([
    ['no agent', null],
    ['a revoked agent', agent(A, T1, 'Revoked')],
  ])('key_bound_no_active_agent: an Active key with %s', (_name, a) => {
    expect(decide2([view(NS84532, key(A), a), view(LEGACY, null, null)]).verdict).toEqual({
      decision: 'refuse',
      reason: 'key_bound_no_active_agent',
    });
  });

  it('owner_mismatch: an Active key whose Active agent has another owner', () => {
    expect(decide2([view(NS84532, key(A), agent(B, T1)), view(LEGACY, null, null)]).verdict).toEqual({
      decision: 'refuse',
      reason: 'owner_mismatch',
    });
  });

  it('owner_mismatch in one namespace outranks no agent in another, whatever the order', () => {
    const views = [view(NS84532, key(A), null), view(LEGACY, key(A), agent(B, T1))];
    expect(decide2(views).verdict).toEqual({ decision: 'refuse', reason: 'owner_mismatch' });
    expect(decide2([...views].reverse()).verdict).toEqual({ decision: 'refuse', reason: 'owner_mismatch' });
  });

  it('a refusal selects nothing and says so', () => {
    const d = decide2([view(LEGACY, key(A), null)]);
    expect(d.decoded).toMatchObject({
      selected: null,
      agentUri: null,
      metadataHash: null,
      agentWallet: null,
      agentWalletIsOwner: null,
    });
  });
});

describe('with one namespace it decides exactly as the v1 decision does', () => {
  const keys: (KeyRecord | null)[] = [null, key(A), key(A, 'Revoked')];
  const agents: (AgentRecordExt | null)[] = [null, agent(A, T1), agent(B, T1), agent(A, T1, 'Revoked')];
  const pins = [
    undefined,
    { expectedOwner: A },
    { expectedOwner: B },
    { expectedToken: T1 },
    { expectedToken: T2 },
  ];
  const cases = keys.flatMap((k) => agents.flatMap((a) => pins.map((pin) => ({ k, a, pin }))));

  it.each(cases.map((c, i) => [i, c] as const))('combination %i', (_i, { k, a, pin }) => {
    const v1 = decide({ key: k, agent: a, policy: { ...DEFAULT_POLICY, ...(pin ? { pin } : {}) } });
    const v2 = decide2([view(LEGACY, k, a)], pin);
    expect(v2.verdict).toEqual(v1.verdict);
    expect(v2.pin).toEqual(v1.pin);
    expect(v2.decoded.selected?.tokenId ?? null).toEqual(
      v1.verdict.decision === 'accept' || v1.verdict.reason === 'pin_mismatch' ? (a?.tokenId ?? null) : null,
    );
  });
});

describe('the policy list order does not change the verdict', () => {
  const permutations = <T>(items: T[]): T[][] =>
    items.length <= 1
      ? [items]
      : items.flatMap((item, i) =>
          permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
        );
  const scenarios: [string, NamespaceView[], { expectedOwner?: string } | undefined][] = [
    [
      'conflict',
      [view(NS84532, key(B), agent(B, T2)), view(LEGACY, key(A), agent(A, T1)), view(NS1, null, null)],
      undefined,
    ],
    [
      'migration, key only',
      [view(NS84532, key(A), null), view(LEGACY, key(A), agent(A, T1)), view(NS1, null, null)],
      undefined,
    ],
    [
      'revoked legacy',
      [view(NS84532, key(A), agent(A, T1)), view(LEGACY, key(A, 'Revoked'), null), view(NS1, null, null)],
      undefined,
    ],
    ['unbound', [view(NS84532, null, null), view(LEGACY, null, null), view(NS1, null, null)], undefined],
    [
      'owner mismatch',
      [view(NS84532, key(A), null), view(LEGACY, key(A), agent(B, T1)), view(NS1, null, null)],
      undefined,
    ],
    [
      'pin mismatch',
      [view(NS84532, key(A), agent(A, T1)), view(LEGACY, key(A), agent(A, T2)), view(NS1, null, null)],
      { expectedOwner: B },
    ],
  ];
  it.each(scenarios)('%s', (_name, views, pin) => {
    const first = decide2(views, pin);
    for (const order of permutations(views)) {
      const d = decide2(order, pin);
      expect(d.verdict.decision).toBe(first.verdict.decision);
      expect(d.verdict.reason).toBe(first.verdict.reason);
      expect(d.decoded.selected?.keyOwner ?? null).toBe(first.decoded.selected?.keyOwner ?? null);
      // the matches are listed in the order given
      expect(d.decoded.matches.map((m) => m.namespace)).toEqual(order.map((v) => v.namespace));
    }
  });

  it('the records of a conflict are listed in the order given, and are the same set', () => {
    const [x, y] = [view(NS84532, key(B), null), view(LEGACY, key(A), null)];
    const one = decide2([x, y]).verdict as { detail: { records: { namespace: string }[] } };
    const two = decide2([y, x]).verdict as { detail: { records: { namespace: string }[] } };
    expect(one.detail.records.map((r) => r.namespace)).toEqual([NS84532, LEGACY]);
    expect(two.detail.records.map((r) => r.namespace)).toEqual([LEGACY, NS84532]);
  });
});

describe('pins apply to the selected match only', () => {
  const views = [view(NS84532, key(A), agent(A, T1)), view(LEGACY, key(A), agent(A, T2))];
  it('an owner pin that matches passes', () => {
    expect(decide2(views, { expectedOwner: A })).toMatchObject({
      verdict: { decision: 'accept' },
      pin: { result: 'pass' },
    });
  });
  it('an owner pin that differs refuses with pin_mismatch and still records the selection', () => {
    const d = decide2(views, { expectedOwner: B });
    expect(d.verdict).toEqual({
      decision: 'refuse',
      reason: 'pin_mismatch',
      detail: { field: 'owner', expected: B, got: A },
    });
    expect(d.pin).toEqual({ result: 'fail', field: 'owner', expected: B, got: A });
    expect(d.decoded.selected?.namespace).toBe(NS84532);
  });
  it('a token pin is compared with the token of the selected namespace', () => {
    expect(decide2(views, { expectedToken: T1 }).verdict.decision).toBe('accept');
    expect(decide2(views, { expectedToken: T2 }).verdict).toMatchObject({
      reason: 'pin_mismatch',
      detail: { field: 'token', got: T1 },
    });
  });
});

describe('what is recorded from the selected agent', () => {
  it('the card uri and hash, and whether the wallet is the owner itself', () => {
    const hash = 'ab'.repeat(32);
    const own = decide2([
      view(
        LEGACY,
        key(A),
        agent(A, T1, 'Active', { agentUri: 'https://example.invalid/card.json', metadataHash: hash }),
      ),
    ]);
    expect(own.decoded).toMatchObject({
      agentUri: 'https://example.invalid/card.json',
      metadataHash: hash,
      agentWallet: A,
      agentWalletIsOwner: true,
    });
    const separate = decide2([view(LEGACY, key(A), agent(A, T1, 'Active', { agentWallet: B }))]);
    expect(separate.decoded).toMatchObject({ agentWallet: B, agentWalletIsOwner: false });
    const none = decide2([view(LEGACY, key(A), agent(A, T1, 'Active', { agentWallet: null }))]);
    expect(none.decoded).toMatchObject({ agentWallet: null, agentWalletIsOwner: null });
  });
});

describe('referenceOwnerV2, the owner a context is judged against', () => {
  it('prefers a pinned owner, then the first Active key, then the first key, then nothing', () => {
    expect(referenceOwnerV2([view(NS84532, key(B), null)], { pin: { expectedOwner: A } })).toBe(A);
    expect(referenceOwnerV2([view(NS84532, key(B, 'Revoked'), null), view(LEGACY, key(A), null)], {})).toBe(
      A,
    );
    expect(referenceOwnerV2([view(NS84532, null, null), view(LEGACY, key(B, 'Revoked'), null)], {})).toBe(B);
    expect(referenceOwnerV2([view(NS84532, null, null)], {})).toBeNull();
  });
});
