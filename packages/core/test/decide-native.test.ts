import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decideNative } from '../src/decide-v2.js';
import type { AgentRecordExt } from '../src/registry.js';
import { announce, fuzz } from './support/fuzz.js';

announce('decide-native');

// The decision for a native payment, on its own: no key is bound on that rail, so no key record is read or made up. The payer is
// tied to the agent the payment names by the agent's registered wallet.
const SENDER = '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann';
const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const OTHER = '3tYL6gbwkyr5D3DhLuJKgxXTFqnjf7NrbEFtw9o1r3qhjV8gZ8';
const TOKEN = '6b06000000000000';

const agent = (over: Partial<AgentRecordExt> = {}): AgentRecordExt => ({
  tokenId: TOKEN,
  owner: OWNER,
  status: 'Active',
  agentWallet: SENDER,
  hasExternalReference: false,
  revocationReason: null,
  revokedAt: null,
  agentUri: null,
  metadataHash: null,
  ...over,
});
const decide = (
  over: { agent?: AgentRecordExt | null; wallet?: string | null | undefined; pin?: object } = {},
) =>
  decideNative({
    agent: 'agent' in over ? over.agent! : agent(),
    wallet: 'wallet' in over ? over.wallet : SENDER,
    sender: SENDER,
    policy: over.pin === undefined ? {} : { pin: over.pin },
  });

describe('the native decision', () => {
  it('accepts an Active agent whose registered wallet is the sender, selecting the agent owner, with null key fields', () => {
    const d = decide();
    expect(d.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(d.decoded.matches).toEqual([
      {
        namespace: 'ccd-account',
        via: 'agent-wallet',
        keyOwner: null,
        keyStatus: null,
        agentOwner: OWNER,
        agentStatus: 'Active',
        tokenId: TOKEN,
      },
    ]);
    expect(d.decoded.selected).toEqual({ namespace: 'ccd-account', owner: OWNER, tokenId: TOKEN });
    expect(d.decoded.agentWallet).toBe(SENDER);
    expect(d.decoded.agentWalletIsOwner).toBe(false);
    expect(d.pin).toEqual({ result: 'none' });
  });

  it('flags an agent whose wallet is its owner own account', () => {
    const d = decideNative({
      agent: agent({ owner: SENDER }),
      wallet: SENDER,
      sender: SENDER,
      policy: {},
    });
    expect(d.verdict.decision).toBe('accept');
    expect(d.decoded.agentWalletIsOwner).toBe(true);
  });

  it.each([
    ['a token with no agent', { agent: null, wallet: undefined }, 'wallet_mismatch'],
    [
      'a revoked agent',
      { agent: agent({ status: 'Revoked' }), wallet: undefined },
      'key_bound_no_active_agent',
    ],
    ['a sender that is not the wallet', { wallet: OTHER }, 'wallet_mismatch'],
    ['an agent with no wallet', { wallet: null }, 'wallet_mismatch'],
    ['a wallet that was not read for an Active agent', { wallet: undefined }, 'wallet_mismatch'],
  ])('refuses %s', (_name, over, reason) => {
    const d = decide(over);
    expect(d.verdict).toEqual({ decision: 'refuse', reason });
    expect(d.decoded.selected).toBeNull();
    // whatever the refusal, no key fact is ever recorded
    for (const m of d.decoded.matches)
      expect([m.via, m.keyOwner, m.keyStatus]).toEqual(['agent-wallet', null, null]);
  });

  it('records the wallet that was read when it is not the sender, as the evidence, and nothing selected', () => {
    const d = decide({ wallet: OTHER });
    expect(d.decoded.agentWallet).toBe(OTHER);
    expect(d.decoded.agentWalletIsOwner).toBe(false);
    expect(decide({ wallet: null }).decoded.agentWallet).toBeNull();
    // a revoked agent's wallet is never read, so none is recorded
    expect(decide({ agent: agent({ status: 'Revoked' }), wallet: undefined }).decoded.agentWallet).toBeNull();
  });

  it('applies a pin on the owner or the token to an accepted agent, and only then', () => {
    expect(decide({ pin: { expectedOwner: OWNER, expectedToken: TOKEN } }).pin).toEqual({ result: 'pass' });
    const owner = decide({ pin: { expectedOwner: OTHER } });
    expect(owner.verdict).toEqual({
      decision: 'refuse',
      reason: 'pin_mismatch',
      detail: { field: 'owner', expected: OTHER, got: OWNER },
    });
    expect(owner.pin).toMatchObject({ result: 'fail', field: 'owner' });
    expect(decide({ pin: { expectedToken: '0000000000000000' } }).verdict).toMatchObject({
      reason: 'pin_mismatch',
      detail: { field: 'token' },
    });
    // a wallet that is not the sender is refused for that, whatever the pin says
    expect(decide({ wallet: OTHER, pin: { expectedOwner: OTHER } }).verdict.reason).toBe('wallet_mismatch');
  });
});

describe('the native decision, over every input', () => {
  const account = fc.constantFrom(SENDER, OWNER, OTHER);
  const record = fc.record({
    tokenId: fc.constantFrom(TOKEN, '0000000000000001'),
    owner: account,
    status: fc.constantFrom('Active' as const, 'Revoked' as const),
  });

  it('accepts exactly when there is an Active agent whose wallet is the sender, and never records a key', () => {
    fc.assert(
      fc.property(
        fc.option(record, { nil: null }),
        fc.option(fc.option(account, { nil: null }), { nil: undefined }),
        (maybe, wallet) => {
          const d = decideNative({
            agent: maybe === null ? null : agent(maybe),
            wallet,
            sender: SENDER,
            policy: {},
          });
          const should = maybe !== null && maybe.status === 'Active' && wallet === SENDER;
          expect(d.verdict.decision === 'accept').toBe(should);
          expect(d.decoded.selected !== null).toBe(should);
          for (const m of d.decoded.matches)
            expect([m.via, m.keyOwner, m.keyStatus]).toEqual(['agent-wallet', null, null]);
          if (d.decoded.selected !== null)
            expect(Object.keys(d.decoded.selected).sort()).toEqual(['namespace', 'owner', 'tokenId']);
        },
      ),
      fuzz(500),
    );
  });
});
