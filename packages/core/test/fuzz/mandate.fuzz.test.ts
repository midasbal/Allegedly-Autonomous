import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MANDATE_MAX_VALUE_BYTES,
  applyMandate,
  assessMandate,
  buildMandate,
  mandateBreaks,
  parseMandate,
  type MandateInput,
  type MandatePayment,
  type ParsedMandate,
} from '../../src/mandate.js';
import type { DecodedV2, VerdictV2 } from '../../src/types-v2.js';
import { announce, fuzz } from '../support/fuzz.js';
import {
  OWNERS,
  address,
  amount,
  hexOf,
  hexString,
  mandateInput,
  net,
  owner,
  valid,
} from '../support/mandate-generators.js';

announce('mandate.fuzz');

const parsedOf = (text: string): ParsedMandate => {
  const p = parseMandate(text);
  if (!p.ok) throw new Error(p.why);
  return p.mandate;
};

describe('the mandate grammar, over random values', () => {
  it('whatever is built parses back to the same fields, with addresses in lower case', () => {
    fc.assert(
      fc.property(mandateInput, (input) => {
        const m = parsedOf(buildMandate(input));
        expect(m.owner).toBe(input.owner);
        expect(m.net).toBe(input.net);
        expect(m.exp).toBe(String(input.exp));
        expect(m.asset).toBe(input.asset?.toLowerCase());
        expect(m.max).toBe(input.max === undefined ? undefined : String(input.max));
        expect(m.payees).toEqual(input.payees?.map((p) => p.toLowerCase()));
      }),
      fuzz(500),
    );
  });

  it('is total: it never throws on any string, and refuses everything with a character outside the grammar', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 600 }), (text) => {
        const r = parseMandate(text);
        // an accepted value is printable ASCII with no space and no quote
        if (r.ok) expect(/^[\x21\x23-\x7e]+$/.test(text)).toBe(true);
      }),
      fuzz(800),
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 600 }), (text) => {
        expect(() => parseMandate(text)).not.toThrow();
      }),
      fuzz(800),
    );
  });

  it('accepted values hold no space, no quote and no control character, and are within the size limit', () => {
    fc.assert(
      fc.property(valid, (text) => {
        expect(text.length).toBeLessThanOrEqual(MANDATE_MAX_VALUE_BYTES);
        expect(/[\s"\u0000-\u001f\u007f-￿]/.test(text)).toBe(false);
      }),
      fuzz(300),
    );
  });

  it('one changed character either keeps it a mandate that rebuilds to itself, or makes it malformed', () => {
    const noise = fc.constantFrom(
      ';',
      '=',
      '|',
      ' ',
      '"',
      '\n',
      'é',
      ':',
      '0',
      'x',
      '-',
      '+',
      '.',
      ',',
      '&',
      '%',
    );
    fc.assert(
      fc.property(valid, fc.nat(), noise, (text, at, ch) => {
        const i = at % text.length;
        const mutated = text.slice(0, i) + ch + text.slice(i + 1);
        const r = parseMandate(mutated);
        if (!r.ok) return;
        // a mutated value that still parses is a mandate whose rebuilt form parses to the same fields
        const again = parsedOf(buildMandate(r.mandate as unknown as MandateInput));
        expect(again).toEqual(r.mandate);
      }),
      fuzz(800),
    );
  });

  it('a duplicated field, an unknown field, or a removed required field is always malformed', () => {
    fc.assert(
      fc.property(valid, fc.nat(), (text, at) => {
        const segments = text.split(';');
        const k = at % segments.length;
        expect(parseMandate([...segments, segments[k]!].join(';')).ok).toBe(false);
        expect(parseMandate(`${text};memo=1`).ok).toBe(false);
        const name = segments[k]!.split('=')[0]!;
        const without = segments.filter((_s, idx) => idx !== k).join(';');
        const required = ['v', 'owner', 'net', 'exp'].includes(name);
        const onlyOptional = segments.filter((s) =>
          ['asset', 'max', 'payees'].includes(s.split('=')[0]!),
        ).length;
        const stillValid = !required && !(onlyOptional === 1);
        expect(parseMandate(without).ok).toBe(stillValid);
      }),
      fuzz(800),
    );
  });
});

describe('the status of a stored mandate, over random inputs', () => {
  const slot = fc.integer({ min: 1, max: 4_000_000_000 });

  it('stale iff it names another owner, and a stale mandate is never anything else, whatever its expiry says', () => {
    fc.assert(
      fc.property(mandateInput, owner, slot, (input, agentOwner, slotUnix) => {
        const d = assessMandate({ valueHex: hexOf(buildMandate(input)), agentOwner, slotUnix });
        expect(d.status === 'stale').toBe(input.owner !== agentOwner);
        if (d.status === 'stale') {
          expect(d.parsed).toBeUndefined();
          expect(d.ownerMatches).toBe(false);
        }
      }),
      fuzz(800),
    );
  });

  it('for the owner it names, it is expired exactly when exp is at or before the slot time of the pinned block', () => {
    fc.assert(
      fc.property(mandateInput, slot, (input, slotUnix) => {
        const d = assessMandate({ valueHex: hexOf(buildMandate(input)), agentOwner: input.owner, slotUnix });
        expect(d.status).toBe(Number(input.exp) <= slotUnix ? 'expired' : 'valid');
      }),
      fuzz(800),
    );
  });

  it('is a function of its inputs alone: a different local clock gives the same answer', () => {
    fc.assert(
      fc.property(
        mandateInput,
        slot,
        fc.integer({ min: 0, max: 5_000_000_000 }),
        (input, slotUnix, clock) => {
          const args = { valueHex: hexOf(buildMandate(input)), agentOwner: input.owner, slotUnix };
          const before = assessMandate(args);
          const realNow = Date.now;
          try {
            Date.now = () => clock * 1000;
            expect(assessMandate(args)).toEqual(before);
          } finally {
            Date.now = realNow;
          }
        },
      ),
      fuzz(300),
    );
  });

  it('absent for no entry or an empty one, malformed for any byte string that is not a mandate', () => {
    fc.assert(
      fc.property(hexString(0, 120), owner, slot, (hex, agentOwner, slotUnix) => {
        const lower = hex.toLowerCase();
        const d = assessMandate({ valueHex: lower, agentOwner, slotUnix });
        if (lower === '') expect(d.status).toBe('absent');
        else expect(['malformed', 'stale', 'expired', 'valid']).toContain(d.status);
        if (d.status === 'valid' || d.status === 'stale' || d.status === 'expired')
          expect(parseMandate(Buffer.from(lower, 'hex').toString('latin1')).ok).toBe(true);
      }),
      fuzz(400),
    );
    expect(assessMandate({ valueHex: null, agentOwner: OWNERS[0]!, slotUnix: 1 }).status).toBe('absent');
  });
});

describe('what a payment may do under a valid mandate, over random payments', () => {
  const payment = (m: ParsedMandate): fc.Arbitrary<MandatePayment> =>
    fc.record({
      network: fc.oneof(fc.constant(m.net), net),
      asset: fc.oneof(fc.constant(m.asset ?? `0x${'1'.repeat(40)}`), address),
      payTo: fc.oneof(fc.constantFrom(...(m.payees ?? [`0x${'2'.repeat(40)}`])), address),
      value: fc.oneof(
        amount.map(String),
        fc.constant(m.max ?? '0'),
        fc.constant(m.max === undefined ? '1' : (BigInt(m.max) + 1n).toString()),
      ),
    });
  const pair = mandateInput.chain((input) =>
    payment(parsedOf(buildMandate(input))).map((p) => ({ input, p })),
  );

  it('names the first of network, asset, max, payee that the payment breaks, found here independently', () => {
    fc.assert(
      fc.property(pair, ({ input, p }) => {
        const m = parsedOf(buildMandate(input));
        const expected =
          p.network !== input.net
            ? 'network'
            : input.asset !== undefined && p.asset.toLowerCase() !== input.asset.toLowerCase()
              ? 'asset'
              : input.max !== undefined && BigInt(p.value) > BigInt(input.max)
                ? 'max'
                : input.payees !== undefined &&
                    !input.payees.map((a) => a.toLowerCase()).includes(p.payTo.toLowerCase())
                  ? 'payee'
                  : null;
        expect(mandateBreaks(m, p)).toBe(expected);
      }),
      fuzz(1000),
    );
  });

  it('never refuses a payment inside every limit, and compares addresses without regard to case', () => {
    fc.assert(
      fc.property(mandateInput, (input) => {
        const m = parsedOf(buildMandate(input));
        const inside: MandatePayment = {
          network: m.net,
          asset: (m.asset ?? `0x${'a'.repeat(40)}`).toUpperCase().replace('0X', '0x'),
          payTo: (m.payees?.[0] ?? `0x${'b'.repeat(40)}`).toUpperCase().replace('0X', '0x'),
          value: m.max ?? '5',
        };
        expect(mandateBreaks(m, inside)).toBeNull();
      }),
      fuzz(300),
    );
  });
});

describe('applying a mandate to an accepted decision, over random cases', () => {
  const accepted: VerdictV2 = { decision: 'accept', reason: 'accountable' };
  const decoded = { matches: [], selected: null } as unknown as DecodedV2;
  const stored = fc.oneof(
    valid.map(hexOf),
    fc.constant(null),
    fc.constant(''),
    hexString(0, 40).map((h) => h.toLowerCase()),
  );
  const policy = fc.constantFrom<'enforce' | 'require'>('enforce', 'require');
  const slot = fc.integer({ min: 1, max: 4_000_000_000 });
  const pay = fc.record({ network: net, asset: address, payTo: address, value: amount.map(String) });

  it('"enforce" never asks for a mandate, and "require" asks only when it is absent or stale', () => {
    fc.assert(
      fc.property(stored, policy, owner, slot, pay, (valueHex, p, agentOwner, slotUnix, payment) => {
        const r = applyMandate({
          verdict: accepted,
          decoded,
          policy: p,
          valueHex,
          slotUnix,
          agentOwner,
          payment,
        });
        const status = r.decoded.mandate!.status;
        const required = r.verdict.decision === 'refuse' && r.verdict.reason === 'mandate_required';
        expect(required).toBe(p === 'require' && (status === 'absent' || status === 'stale'));
        if (status === 'malformed' || status === 'expired')
          expect(r.verdict).toMatchObject({ reason: 'mandate_violation' });
        if (status === 'absent' || status === 'stale') expect(r.decoded.mandate!.parsed).toBeUndefined();
      }),
      fuzz(800),
    );
  });

  it('a mandate is never enforced against an owner it does not name', () => {
    fc.assert(
      fc.property(mandateInput, owner, policy, slot, pay, (input, agentOwner, p, slotUnix, payment) => {
        fc.pre(input.owner !== agentOwner);
        const r = applyMandate({
          verdict: accepted,
          decoded,
          policy: p,
          valueHex: hexOf(buildMandate(input)),
          slotUnix,
          agentOwner,
          payment,
        });
        // whatever the payment, however expired or small the limits, only "require" can refuse a stale mandate, and
        // only for lack of a mandate, never for a violation
        if (r.verdict.decision === 'refuse') {
          expect(p).toBe('require');
          expect(r.verdict.reason).toBe('mandate_required');
        } else {
          expect(r.verdict).toEqual(accepted);
        }
        expect(r.decoded.mandate!.status).toBe('stale');
      }),
      fuzz(800),
    );
  });

  it('mandate expiry depends only on the pinned block: the same bytes and block give the same verdict at any clock', () => {
    fc.assert(
      fc.property(
        mandateInput,
        policy,
        slot,
        pay,
        fc.integer({ min: 0, max: 5_000_000_000 }),
        (input, p, slotUnix, payment, clock) => {
          const args = {
            verdict: accepted,
            decoded,
            policy: p,
            valueHex: hexOf(buildMandate(input)),
            slotUnix,
            agentOwner: input.owner,
            payment,
          };
          const before = applyMandate(args);
          const realNow = Date.now;
          try {
            Date.now = () => clock * 1000;
            expect(applyMandate(args)).toEqual(before);
          } finally {
            Date.now = realNow;
          }
          const expired = Number(input.exp) <= slotUnix;
          if (expired)
            expect(before.verdict).toEqual({
              decision: 'refuse',
              reason: 'mandate_violation',
              detail: { field: 'expired' },
            });
        },
      ),
      fuzz(500),
    );
  });
});
