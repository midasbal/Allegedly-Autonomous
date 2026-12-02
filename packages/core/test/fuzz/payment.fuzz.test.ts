import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { evaluatePayment, parseRequirements } from '../../src/payment.js';
import { DEFAULT_POLICY } from '../../src/policy.js';
import { resolveV2 } from '../../src/resolver-v2.js';
import { loadNamespaceCase } from '../support/fixtures.js';
import { announce, fuzz } from '../support/fuzz.js';
import { NOW, REQUIREMENTS, signedPayment, type SignedPayment } from '../support/payments.js';
import { RecordedChainReader } from '../support/recorded-reader.js';

announce('payment.fuzz');

// Every refusal the payment layer can give, and the detail each one may carry.
const PRECHECK = new Set([
  'malformed_payload',
  'scheme_unsupported',
  'network_not_allowed',
  'network_mismatch',
  'asset_mismatch',
  'pay_to_mismatch',
  'amount_mismatch',
  'not_yet_valid',
  'expired',
  'nonce_shape',
  'address_shape',
  'missing_eip712_domain',
]);
const UNSUPPORTED = new Set(['permit2', 'erc6492', 'non_ecdsa_length']);

const options = { policy: DEFAULT_POLICY, nowUnix: NOW };

/** Whatever an evaluation returned, its verdict is accept-so-far (null) or one of the defined refusals. */
function expectDefined(verdict: Awaited<ReturnType<typeof evaluatePayment>>['verdict']): void {
  if (verdict === null) return;
  expect(verdict.decision).toBe('refuse');
  if (verdict.reason === 'precheck_failed') expect(PRECHECK.has(verdict.detail)).toBe(true);
  else if (verdict.reason === 'unsupported_signature') expect(UNSUPPORTED.has(verdict.detail)).toBe(true);
  else expect(verdict.reason).toBe('signature_mismatch');
}

const str = fc.oneof(fc.string(), fc.constantFrom('0x', '', '0x00', '__proto__', 'constructor'));
const anyValue = fc.oneof(fc.anything(), fc.jsonValue(), str);
const hexOf = (length: number): fc.Arbitrary<string> =>
  fc
    .array(fc.constantFrom(...'0123456789abcdefABCDEF'.split('')), { minLength: length, maxLength: length })
    .map((a) => a.join(''));

/** A payload shaped like the real thing, with every part replaced by something that may or may not fit. */
const shaped = fc.record(
  {
    x402Version: anyValue,
    accepted: fc.oneof(
      anyValue,
      fc.record(
        { network: anyValue, asset: anyValue, payTo: anyValue, amount: anyValue },
        { requiredKeys: [] },
      ),
    ),
    payload: fc.oneof(
      anyValue,
      fc.record(
        {
          signature: fc.oneof(
            anyValue,
            hexOf(130).map((h) => `0x${h}`),
            hexOf(128).map((h) => `0x${h}`),
            hexOf(70).map((h) => `0x${h}`),
          ),
          authorization: fc.oneof(
            anyValue,
            fc.record(
              {
                from: fc.oneof(
                  anyValue,
                  hexOf(40).map((h) => `0x${h}`),
                ),
                to: fc.oneof(
                  anyValue,
                  hexOf(40).map((h) => `0x${h}`),
                  fc.constant(REQUIREMENTS.payTo),
                ),
                value: fc.oneof(anyValue, fc.nat().map(String), fc.constant(REQUIREMENTS.amount)),
                validAfter: fc.oneof(anyValue, fc.nat().map(String)),
                validBefore: fc.oneof(anyValue, fc.nat().map(String)),
                nonce: fc.oneof(
                  anyValue,
                  hexOf(64).map((h) => `0x${h}`),
                ),
              },
              { requiredKeys: [] },
            ),
          ),
          permit2Authorization: anyValue,
        },
        { requiredKeys: [] },
      ),
    ),
  },
  { requiredKeys: [] },
);

describe('evaluatePayment on arbitrary payloads', () => {
  it('never throws on any value, and every outcome is accept-so-far or a defined refusal', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(anyValue, shaped), async (payload) => {
        const evaluation = await evaluatePayment(payload, REQUIREMENTS, options);
        expectDefined(evaluation.verdict);
        // an evaluation that passed has a recovered signer, and one that did not has none that counts
        if (evaluation.verdict === null) expect(evaluation.recovered).not.toBeNull();
      }),
      fuzz(600),
    );
  });

  it('a payload of any shape never panics the full resolution, and is never accepted without reads of its own signer', async () => {
    const reader = new RecordedChainReader(loadNamespaceCase('payer-migrated-now').calls);
    await fc.assert(
      fc.asyncProperty(fc.oneof(anyValue, shaped), async (payload) => {
        const { verdict } = await resolveV2({
          paymentPayload: payload,
          requirements: REQUIREMENTS,
          reader,
          nowUnix: NOW,
        });
        // the recorded reader holds reads for one key only, so no random payload can be accepted
        expect(verdict.decision).toBe('refuse');
      }),
      fuzz(300),
    );
  });

  it('arbitrary requirements either parse or throw an Error, and an evaluation over them never throws anything else', async () => {
    await fc.assert(
      fc.asyncProperty(anyValue, async (input) => {
        let parsed;
        try {
          parsed = parseRequirements(input);
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
          return;
        }
        const evaluation = await evaluatePayment({}, parsed, options);
        expectDefined(evaluation.verdict);
      }),
      fuzz(400),
    );
  });
});

describe('a valid payment with one signed field changed never yields the original signer as accountable', () => {
  let good: SignedPayment;
  beforeAll(async () => {
    good = await signedPayment();
  });

  const uint = fc.bigInt({ min: 0n, max: (1n << 64n) - 1n }).map(String);
  /** One change to one field the signer's key signed: the digest differs, so the recovered key must differ. */
  const change = fc.oneof(
    fc.record({ field: fc.constant('from' as const), value: hexOf(40).map((h) => `0x${h}`) }),
    fc.record({ field: fc.constant('to' as const), value: hexOf(40).map((h) => `0x${h}`) }),
    fc.record({ field: fc.constant('value' as const), value: uint }),
    fc.record({ field: fc.constant('validAfter' as const), value: uint }),
    fc.record({ field: fc.constant('validBefore' as const), value: uint }),
    fc.record({ field: fc.constant('nonce' as const), value: hexOf(64).map((h) => `0x${h}`) }),
  );

  it('evaluatePayment: any such change is refused, or recovers some other signer', async () => {
    await fc.assert(
      fc.asyncProperty(change, async ({ field, value }) => {
        fc.pre(String(good.authorization[field]).toLowerCase() !== value.toLowerCase());
        const mutated = structuredClone(good.paymentPayload);
        mutated.payload.authorization[field] = value;
        const evaluation = await evaluatePayment(mutated, REQUIREMENTS, options);
        expectDefined(evaluation.verdict);
        const sameSigner = evaluation.recovered?.address.toLowerCase() === good.account.address.toLowerCase();
        expect(evaluation.verdict === null && sameSigner).toBe(false);
      }),
      fuzz(500),
    );
  });

  it('evaluatePayment: a changed signature byte is refused, or recovers some other signer', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 63 }),
        fc.integer({ min: 1, max: 15 }),
        async (at, delta) => {
          // change one hex digit inside r or s, by a non-zero amount, so the digit is certainly different
          const sig = good.signature;
          const i = 2 + at * 2;
          const digit = (parseInt(sig[i]!, 16) + delta) % 16;
          const mutatedSig = `${sig.slice(0, i)}${digit.toString(16)}${sig.slice(i + 1)}`;
          const mutated = structuredClone(good.paymentPayload);
          mutated.payload.signature = mutatedSig as typeof mutated.payload.signature;
          const evaluation = await evaluatePayment(mutated, REQUIREMENTS, options);
          expectDefined(evaluation.verdict);
          const sameSigner =
            evaluation.recovered?.address.toLowerCase() === good.account.address.toLowerCase();
          expect(evaluation.verdict === null && sameSigner).toBe(false);
        },
      ),
      fuzz(300),
    );
  });

  it('control: the unchanged payment is accepted so far, and its signer is the key that signed it', async () => {
    const evaluation = await evaluatePayment(good.paymentPayload, REQUIREMENTS, options);
    expect(evaluation.verdict).toBeNull();
    expect(evaluation.recovered?.address.toLowerCase()).toBe(good.account.address.toLowerCase());
  });
});

describe('the full resolution of a real accountable payment with one signed field changed', () => {
  // RECORDED from the live testnet: the demo payer key is accountable. The recorded reader holds reads for that key only.
  const c = loadNamespaceCase('payer-migrated-now');
  const payload = c.paymentPayload as {
    payload: { authorization: Record<string, string>; signature: string };
  };
  const reader = () => new RecordedChainReader(c.calls);
  const resolve = (paymentPayload: unknown) =>
    resolveV2({
      paymentPayload,
      requirements: c.requirements,
      policy: c.policy,
      reader: reader(),
      nowUnix: c.nowUnix,
    });
  const uint = fc.bigInt({ min: 0n, max: (1n << 64n) - 1n }).map(String);
  const change = fc.oneof(
    fc.record({ field: fc.constant('from'), value: hexOf(40).map((h) => `0x${h}`) }),
    fc.record({ field: fc.constant('to'), value: hexOf(40).map((h) => `0x${h}`) }),
    fc.record({ field: fc.constant('value'), value: uint }),
    fc.record({ field: fc.constant('validAfter'), value: uint }),
    fc.record({ field: fc.constant('validBefore'), value: uint }),
    fc.record({ field: fc.constant('nonce'), value: hexOf(64).map((h) => `0x${h}`) }),
  );

  it('control: the recorded payment is accepted as accountable', async () => {
    expect((await resolve(c.paymentPayload)).verdict).toEqual({ decision: 'accept', reason: 'accountable' });
  });

  it('any one signed field changed is refused, and the payer is never reported as the accountable original', async () => {
    await fc.assert(
      fc.asyncProperty(change, async ({ field, value }) => {
        fc.pre(payload.payload.authorization[field]!.toLowerCase() !== value.toLowerCase());
        const mutated = structuredClone(c.paymentPayload) as typeof payload;
        mutated.payload.authorization[field] = value;
        const { verdict, body } = await resolve(mutated);
        expect(verdict.decision).toBe('refuse');
        expect(body.binding.matched).toBeNull();
      }),
      fuzz(400),
    );
  });

  it('a changed signature digit is refused too', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 63 }),
        fc.integer({ min: 1, max: 15 }),
        async (at, delta) => {
          const sig = payload.payload.signature;
          const i = 2 + at * 2;
          const digit = (parseInt(sig[i]!, 16) + delta) % 16;
          const mutated = structuredClone(c.paymentPayload) as typeof payload;
          mutated.payload.signature = `${sig.slice(0, i)}${digit.toString(16)}${sig.slice(i + 1)}`;
          expect((await resolve(mutated)).verdict.decision).toBe('refuse');
        },
      ),
      fuzz(200),
    );
  });
});
