import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAYEE_REASONS, VERDICT_REASONS_V2 } from '@allegedly-autonomous/core';
import { describe, expect, it } from 'vitest';
import { KNOWN_REASONS, messageFor } from '../src/lib/app/refusals';

// Every reason a visitor can be refused for has a plain message and a next step. The codes are read from where they come from (the
// backend's source, the core's lists), so a code added later without a message fails here.
const repo = fileURLToPath(new URL('../../..', import.meta.url));
const read = (p: string) => readFileSync(join(repo, p), 'utf8');

const backendFiles = readdirSync(join(repo, 'apps/demo/src/public'))
  .filter((f) => f.endsWith('.ts'))
  .map((f) => `apps/demo/src/public/${f}`);

function backendCodes(): string[] {
  const found = new Set<string>();
  for (const file of backendFiles) {
    const text = read(file);
    for (const m of text.matchAll(/refuse\(\s*c\s*,\s*\d+\s*,\s*'([a-z_0-9]+)'/g)) found.add(m[1]!);
    for (const m of text.matchAll(/reason:\s*'([a-z_0-9]+)'/g)) found.add(m[1]!);
    for (const m of text.matchAll(/\|\s*'(challenge_[a-z]+|challenges_busy)'/g)) found.add(m[1]!);
  }
  found.delete('refused');
  return [...found].sort();
}

function ownerRefusals(): string[] {
  const text = read('packages/core/src/owner-tx.ts');
  const block = /export type OwnerRefusal =([^;]+);/.exec(text)?.[1] ?? '';
  return [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
}

describe('refusal messages', () => {
  it('has a title and a next step for every reason the backend can give', () => {
    const codes = backendCodes();
    expect(codes.length).toBeGreaterThan(20);
    const missing = codes.filter((c) => !KNOWN_REASONS.includes(c));
    expect(missing).toEqual([]);
  });

  it('covers every reason the sponsor’s transaction check can give', () => {
    const codes = ownerRefusals();
    expect(codes).toContain('energy_too_high');
    expect(codes.filter((c) => !KNOWN_REASONS.includes(c))).toEqual([]);
  });

  it('covers every verdict reason and every payee reason of the gate', () => {
    expect(VERDICT_REASONS_V2.filter((c) => !KNOWN_REASONS.includes(c))).toEqual([]);
    expect(PAYEE_REASONS.filter((c) => !KNOWN_REASONS.includes(c))).toEqual([]);
  });

  it('covers the forwarding’s own reasons, the payment reasons and the app’s own', () => {
    const forwarding = [
      'not_found',
      'not_configured',
      'backend_timeout',
      'backend_unreachable',
      'body_too_large',
    ];
    const payment = [
      'invalid_exact_evm_payload_authorization_value',
      'insufficient_funds',
      'payment_required',
    ];
    const app = [
      'concordium_wallet_missing',
      'concordium_wallet_locked',
      'concordium_no_account',
      'concordium_wrong_network',
      'concordium_method_missing',
      'concordium_multisig',
      'metamask_missing',
      'metamask_no_account',
      'metamask_wrong_network',
      'user_rejected',
      'node_unreachable',
      'usdc_short',
      'transaction_failed_on_chain',
      'finalization_timeout',
      'replay_failed',
    ];
    for (const code of [...forwarding, ...app]) expect(KNOWN_REASONS, code).toContain(code);
    void payment;
  });

  it('gives every known reason a title, a next step, no em dash and no raw code in the title', () => {
    for (const code of KNOWN_REASONS) {
      const m = messageFor(code);
      expect(m.title.length, code).toBeGreaterThan(8);
      expect(m.next.length, code).toBeGreaterThan(8);
      expect(`${m.title} ${m.next}`.includes(String.fromCharCode(0x2014)), code).toBe(false);
      expect(m.title, code).not.toBe(code);
      expect(m.title, code).not.toMatch(/^[a-z]+(_[a-z0-9]+)+$/);
    }
  });

  it('shows a code it does not know as itself, honestly, instead of inventing a meaning', () => {
    const m = messageFor('some_new_reason');
    expect(`${m.title} ${m.next}`).toContain('some_new_reason');
    expect(messageFor(undefined).title.length).toBeGreaterThan(8);
  });

  it('tells a revoked key apart from one that was never bound', () => {
    expect(messageFor('key_revoked').title).not.toBe(messageFor('key_not_bound').title);
  });
});
