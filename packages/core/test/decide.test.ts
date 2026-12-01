import { describe, expect, it } from 'vitest';
import { ChainReadError } from '../src/chain/pacer.js';
import { DEFAULT_POLICY, parsePolicy, policyHash } from '../src/policy.js';
import {
  parseAgentRecord,
  parseKeyRecord,
  unwrapOption,
  type AgentRecord,
  type KeyRecord,
} from '../src/registry.js';
import { classifyContext, decide } from '../src/resolver.js';
import type { Policy } from '../src/types.js';

const A = '3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV';
const T = '3aazMFk2EmNPwzjhPtwKB4vzdAPCD1ygFYpaetn7RQB1z8ohFs';
const key = (over: Partial<KeyRecord> = {}): KeyRecord => ({ owner: A, status: 'Active', ...over });
const agent = (over: Partial<AgentRecord> = {}): AgentRecord => ({
  tokenId: '5106000000000000',
  owner: A,
  status: 'Active',
  agentWallet: A,
  hasExternalReference: true,
  revocationReason: null,
  revokedAt: null,
  ...over,
});

// These unit tests cover the pure decision function. The same logic is exercised end to end against
// recorded real chain responses in resolver.test.ts.
describe('decide: the owner-match rule', () => {
  it('accepts when the key and agent are Active and have the same owner', () => {
    const d = decide({ key: key(), agent: agent(), policy: DEFAULT_POLICY });
    expect(d.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(d.pin).toEqual({ result: 'none' });
    expect(d.decoded).toMatchObject({
      keyOwner: A,
      agentOwner: A,
      tokenId: '5106000000000000',
      agentWallet: A,
    });
  });

  it('key_not_bound when the key registry has no record', () => {
    expect(decide({ key: null, agent: null, policy: DEFAULT_POLICY }).verdict).toEqual({
      decision: 'refuse',
      reason: 'key_not_bound',
    });
  });

  it('key_revoked when the key record is not Active, even if an agent is linked', () => {
    expect(
      decide({ key: key({ status: 'Revoked' }), agent: agent(), policy: DEFAULT_POLICY }).verdict.reason,
    ).toBe('key_revoked');
  });

  it.each([
    ['no agent is linked', null],
    ['the agent is revoked', agent({ status: 'Revoked' })],
  ])('key_bound_no_active_agent when %s', (_label, a) => {
    expect(decide({ key: key(), agent: a, policy: DEFAULT_POLICY }).verdict.reason).toBe(
      'key_bound_no_active_agent',
    );
  });

  it('owner_mismatch when the key was displaced to another account', () => {
    const d = decide({ key: key({ owner: T }), agent: agent(), policy: DEFAULT_POLICY });
    expect(d.verdict.reason).toBe('owner_mismatch');
    expect(d.decoded.keyOwner).toBe(T);
    expect(d.decoded.agentOwner).toBe(A);
  });
});

describe('decide: the pin', () => {
  const pinned = (pin: NonNullable<Policy['pin']>): Policy => ({ ...DEFAULT_POLICY, pin });

  it('passes when owner and token match the relationship', () => {
    const d = decide({
      key: key(),
      agent: agent(),
      policy: pinned({ expectedOwner: A, expectedToken: '5106000000000000' }),
    });
    expect(d.verdict.decision).toBe('accept');
    expect(d.pin).toEqual({ result: 'pass' });
  });

  it('refuses a thief who took over both the key and a new agent (the owner-only pin)', () => {
    const d = decide({
      key: key({ owner: T }),
      agent: agent({ owner: T, tokenId: '5206000000000000' }),
      policy: pinned({ expectedOwner: A }),
    });
    expect(d.verdict).toEqual({
      decision: 'refuse',
      reason: 'pin_mismatch',
      detail: { field: 'owner', expected: A, got: T },
    });
    expect(d.pin).toEqual({ result: 'fail', field: 'owner', expected: A, got: T });
  });

  it('refuses a different agent for the same owner (the token-only pin)', () => {
    const d = decide({
      key: key(),
      agent: agent({ tokenId: '5206000000000000' }),
      policy: pinned({ expectedToken: '5106000000000000' }),
    });
    expect(d.verdict).toEqual({
      decision: 'refuse',
      reason: 'pin_mismatch',
      detail: { field: 'token', expected: '5106000000000000', got: '5206000000000000' },
    });
  });

  it('checks the owner before the token when both fail', () => {
    const d = decide({
      key: key({ owner: T }),
      agent: agent({ owner: T, tokenId: '5206000000000000' }),
      policy: pinned({ expectedOwner: A, expectedToken: '5106000000000000' }),
    });
    expect(d.verdict.reason === 'pin_mismatch' && d.verdict.detail.field).toBe('owner');
  });

  it('never turns a refusal into an accept: an earlier refusal wins and the pin is not evaluated', () => {
    const d = decide({ key: key(), agent: null, policy: pinned({ expectedOwner: A }) });
    expect(d.verdict.reason).toBe('key_bound_no_active_agent');
    expect(d.pin).toEqual({ result: 'none' });
  });
});

describe('classifyContext', () => {
  it('revoked: the record has status Revoked', () => {
    expect(
      classifyContext({
        record: agent({ status: 'Revoked', revocationReason: 'retired', revokedAt: 't' }),
        referenceOwner: A,
      }),
    ).toBe('revoked');
  });
  it('transferred: the record belongs to a different owner than the relationship', () => {
    expect(
      classifyContext({
        record: agent({ owner: T, hasExternalReference: false, agentWallet: null }),
        referenceOwner: A,
      }),
    ).toBe('transferred');
  });
  it('unlinked: Active, same owner, no external reference', () => {
    expect(classifyContext({ record: agent({ hasExternalReference: false }), referenceOwner: A })).toBe(
      'unlinked',
    );
  });
  it('unknown: no record, or nothing distinguishes it', () => {
    expect(classifyContext({ record: null, referenceOwner: A })).toBe('unknown');
    expect(classifyContext({ record: agent(), referenceOwner: A })).toBe('unknown');
  });
  it('without a reference owner, a revoked record is still revoked and an owner change cannot be seen', () => {
    expect(classifyContext({ record: agent({ status: 'Revoked' }), referenceOwner: null })).toBe('revoked');
    expect(
      classifyContext({ record: agent({ owner: T, hasExternalReference: false }), referenceOwner: null }),
    ).toBe('unlinked');
  });
});

describe('response parsing fails closed', () => {
  it('unwraps the SDK option form', () => {
    expect(unwrapOption({ None: [] })).toBeNull();
    expect(unwrapOption({ Some: [5] })).toBe(5);
  });
  it.each([[null], ['x'], [{}], [{ Some: [] }], [{ Some: [1, 2] }]])(
    'rejects the malformed option %j',
    (value) => {
      expect(() => unwrapOption(value)).toThrow(ChainReadError);
    },
  );
  it('rejects a key record with an unknown status', () => {
    expect(() => parseKeyRecord({ Some: [{ owner: A, status: { Odd: [] } }] })).toThrow(ChainReadError);
  });
  it('rejects an agent record missing a required field', () => {
    expect(() => parseAgentRecord({ Some: [{ owner_account: A, status: { Active: [] } }] })).toThrow(
      ChainReadError,
    );
  });
  it('parses a complete agent record', () => {
    const record = parseAgentRecord({
      Some: [
        {
          token_id: '5106000000000000',
          owner_account: A,
          status: { Revoked: [] },
          agent_wallet: { None: [] },
          external_reference: { None: [] },
          revocation_reason: { Some: ['retired'] },
          revoked_at: { Some: ['2026-12-01T21:31:47.809+00:00'] },
        },
      ],
    });
    expect(record).toEqual({
      tokenId: '5106000000000000',
      owner: A,
      status: 'Revoked',
      agentWallet: null,
      hasExternalReference: false,
      revocationReason: 'retired',
      revokedAt: '2026-12-01T21:31:47.809+00:00',
    });
  });
});

describe('policy', () => {
  it('hashes stably and independently of property order', () => {
    const a = parsePolicy({
      id: 'p',
      version: '1',
      allowedNetworks: ['eip155:84532'],
      pin: { expectedOwner: A },
    });
    const b = parsePolicy({
      pin: { expectedOwner: A },
      allowedNetworks: ['eip155:84532'],
      version: '1',
      id: 'p',
    });
    expect(policyHash(a)).toBe(policyHash(b));
    expect(policyHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(policyHash(a)).not.toBe(policyHash(DEFAULT_POLICY));
  });

  it.each([
    [{}],
    [{ id: 'p', version: '1', allowedNetworks: [] }],
    [{ id: 'p', version: '1', allowedNetworks: ['not a network'] }],
    [{ id: 'p', version: '1', allowedNetworks: ['eip155:84532'], extra: 1 }],
    [{ id: 'p', version: '1', allowedNetworks: ['eip155:84532'], pin: {} }],
    [{ id: 'p', version: '1', allowedNetworks: ['eip155:84532'], pin: { expectedToken: 'XYZ' } }],
    [{ id: 'p', version: '1', allowedNetworks: ['eip155:84532'], pin: { expectedOwner: 'short' } }],
  ])('rejects the invalid policy %j', (value) => {
    expect(() => parsePolicy(value)).toThrow();
  });
});
