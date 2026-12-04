// PayeeResolution.reason is a PayeeReason, not "a PayeeReason or any string": the compiler refuses a reason outside the set, and the
// one place where a reason comes from another type (the gate's own decision) converts it through payeeReasonOf, which fails loudly.
import { describe, expect, it } from 'vitest';
import { VERDICT_REASONS_V2 } from '../src/types-v2.js';
import { PAYEE_REASONS, payeeReasonOf, type PayeeReason, type PayeeResolution } from '../src/payee.js';

describe('PayeeResolution.reason', () => {
  it('is typed as the closed set: a reason outside it does not compile', () => {
    const ok: PayeeResolution['reason'] = 'payee_key_mismatch';
    expect(ok).toBe('payee_key_mismatch');
    // @ts-expect-error a reason that is not in PAYEE_REASONS is refused by the compiler
    const notOk: PayeeResolution['reason'] = 'a_reason_nobody_defined';
    expect(notOk).toBe('a_reason_nobody_defined');
    // the type is exactly the members of the array
    const members: readonly PayeeReason[] = PAYEE_REASONS;
    expect(members).toHaveLength(PAYEE_REASONS.length);
  });

  it('payeeReasonOf returns every member of the set as itself', () => {
    for (const reason of PAYEE_REASONS) expect(payeeReasonOf(reason)).toBe(reason);
  });

  it('payeeReasonOf refuses every gate reason that a payee cannot have, and any other text, with an error that names it', () => {
    const outside = [
      ...VERDICT_REASONS_V2.filter((r) => !(PAYEE_REASONS as readonly string[]).includes(r)),
      'x',
    ];
    // the gate's reasons a decision with an empty policy cannot give (a pin, a mandate, an attestation, a payment, a chain read)
    expect(outside).toContain('pin_mismatch');
    expect(outside).toContain('mandate_required');
    for (const reason of outside)
      expect(() => payeeReasonOf(reason), reason).toThrow(`a reason a payee cannot have (${reason})`);
  });

  it('every reason the gate can give an empty-policy decision is in the set', () => {
    // the reasons of decideV2 and decideNative with no pin (read from decide-v2.ts): all are payee reasons
    for (const reason of [
      'key_not_bound',
      'key_revoked',
      'key_bound_no_active_agent',
      'owner_mismatch',
      'binding_conflict',
      'wallet_mismatch',
    ])
      expect(() => payeeReasonOf(reason), reason).not.toThrow();
  });
});
