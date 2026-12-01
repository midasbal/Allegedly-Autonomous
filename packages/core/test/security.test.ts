import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, parsePolicy } from '../src/policy.js';
import { evaluatePayment, parseRequirements } from '../src/payment.js';
import { validateReceipt } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import { resolve } from '../src/resolver.js';
import type { Receipt } from '../src/types.js';
import { loadRecordedCases, loadRecordedCase } from './support/fixtures.js';
import { RecordedChainReader } from './support/recorded-reader.js';
import { receiptFor } from './support/receipts.js';
import { NOW, REQUIREMENTS, signedPayment } from './support/payments.js';

const opts = { policy: DEFAULT_POLICY, nowUnix: NOW };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('hostile payment input fails closed', () => {
  it('a value with a million digits is refused quickly, without parsing it as a number', async () => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    payload.payload.authorization.value = '9'.repeat(1_000_000);
    const started = performance.now();
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(performance.now() - started).toBeLessThan(500);
    expect(out.verdict).toEqual({
      decision: 'refuse',
      reason: 'precheck_failed',
      detail: 'malformed_payload',
    });
    expect(out.payment.authorization).toBeNull(); // the oversized field is not even stored in the receipt
  });

  it.each([
    ['2^256 in the value', (a: Record<string, string>) => (a['value'] = (2n ** 256n).toString())],
    ['2^256 in validBefore', (a: Record<string, string>) => (a['validBefore'] = (2n ** 256n).toString())],
    ['a negative value', (a: Record<string, string>) => (a['value'] = '-1')],
    ['a hex value', (a: Record<string, string>) => (a['value'] = '0x2710')],
    ['an exponent value', (a: Record<string, string>) => (a['value'] = '1e4')],
    ['a leading zero', (a: Record<string, string>) => (a['value'] = '010000')],
    ['a value with spaces', (a: Record<string, string>) => (a['value'] = ' 10000')],
  ])('refuses %s', async (_label, mutate) => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    mutate(payload.payload.authorization as unknown as Record<string, string>);
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict?.decision).toBe('refuse');
  });

  it('treats exactly 2^256 - 1 as a valid number, so it is refused only as an amount mismatch', async () => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    payload.payload.authorization.value = (2n ** 256n - 1n).toString();
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'precheck_failed', detail: 'amount_mismatch' });
  });

  it.each([
    ['a signature far above the size cap', `0x${'ab'.repeat(5_000_000)}`],
    ['a signature just above the size cap', `0x${'ab'.repeat(8_200)}`],
  ])('refuses %s without hashing or recovering anything', async (_label, signature) => {
    const p = await signedPayment();
    const payload = clone(p.paymentPayload);
    payload.payload.signature = signature as `0x${string}`;
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict).toEqual({
      decision: 'refuse',
      reason: 'precheck_failed',
      detail: 'malformed_payload',
    });
    expect(out.payment.signature).toBeNull();
  });

  it.each([
    [null],
    [undefined],
    ['a string'],
    [42],
    [[]],
    [[1, 2, 3]],
    [{}],
    [{ payload: null }],
    [{ payload: [] }],
    [{ payload: { authorization: null, signature: null } }],
    [
      {
        payload: {
          authorization: { from: 1, to: 2, value: 3, validAfter: 4, validBefore: 5, nonce: 6 },
          signature: 7,
        },
      },
    ],
    [{ payload: { authorization: [], signature: [] } }],
  ])('a payload shaped like %j is refused, never accepted and never thrown on', async (payload) => {
    const out = await evaluatePayment(payload, REQUIREMENTS, opts);
    expect(out.verdict?.decision).toBe('refuse');
  });

  it('a payload carrying a __proto__ key cannot pollute prototypes and is still judged on its fields', async () => {
    const p = await signedPayment();
    const hostile = JSON.parse(
      `{"__proto__":{"polluted":true},"x402Version":2,"accepted":${JSON.stringify(REQUIREMENTS)},"payload":{"__proto__":{"polluted":true},"authorization":${JSON.stringify(p.authorization)},"signature":"${p.signature}"}}`,
    ) as unknown;
    const out = await evaluatePayment(hostile, REQUIREMENTS, opts);
    expect(out.verdict).toBeNull(); // a genuinely valid payment is not harmed by the extra key
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('an out-of-range chain id is a refusal, not a crash', async () => {
    const p = await signedPayment();
    const requirements = clone(REQUIREMENTS);
    requirements.network = `eip155:${'9'.repeat(30)}`;
    const policy = { ...DEFAULT_POLICY, allowedNetworks: [requirements.network] };
    const out = await evaluatePayment(p.paymentPayload, requirements, { policy, nowUnix: NOW });
    expect(out.verdict).toEqual({
      decision: 'refuse',
      reason: 'precheck_failed',
      detail: 'scheme_unsupported',
    });
  });

  it.each([Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY, 2 ** 60])(
    'rejects the invalid clock value %s',
    async (nowUnix) => {
      const p = await signedPayment();
      await expect(
        evaluatePayment(p.paymentPayload, REQUIREMENTS, { policy: DEFAULT_POLICY, nowUnix }),
      ).rejects.toThrow('nowUnix');
    },
  );

  it('an unrecoverable but well-formed signature is a mismatch, not a crash', async () => {
    const p = await signedPayment();
    for (const tail of ['00', '01', '1b', '1c', '1d', 'ff']) {
      const payload = clone(p.paymentPayload);
      payload.payload.signature = `0x${'00'.repeat(64)}${tail}`;
      const out = await evaluatePayment(payload, REQUIREMENTS, opts);
      expect(out.verdict).toEqual({ decision: 'refuse', reason: 'signature_mismatch' });
    }
  });

  it('a resolver call on hostile input never reads the chain and never accepts', async () => {
    const untouched = new RecordedChainReader([]);
    for (const hostile of [null, [], 'x', { payload: { authorization: 'x', signature: 'y' } }]) {
      const { verdict } = await resolve({
        paymentPayload: hostile,
        requirements: REQUIREMENTS,
        reader: untouched,
        nowUnix: NOW,
      });
      expect(verdict.decision).toBe('refuse');
      expect(verdict.reason).not.toBe('chain_read_failed');
    }
  });
});

describe('requirements and policy parsing', () => {
  it('parseRequirements keeps only known fields and drops a __proto__ key', () => {
    const parsed = parseRequirements(
      JSON.parse(
        `{"__proto__":{"polluted":true},"scheme":"exact","network":"eip155:84532","asset":"0x0","amount":"1","payTo":"0x1","extra":{"__proto__":{"polluted":true},"name":"USDC","version":"2","other":"dropped"}}`,
      ),
    );
    expect(parsed).toEqual({
      scheme: 'exact',
      network: 'eip155:84532',
      asset: '0x0',
      amount: '1',
      payTo: '0x1',
      extra: { name: 'USDC', version: '2' },
    });
    expect((Object.prototype as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it.each([
    [null],
    ['x'],
    [{}],
    [{ scheme: 'exact', network: 'n', asset: 'a', amount: 1, payTo: 'p' }],
    [{ scheme: 'exact', network: 'n', asset: 'a', amount: '1', payTo: 'x'.repeat(2000) }],
    [{ scheme: 'exact', network: 'n', asset: 'a', amount: '1', payTo: 'p', maxTimeoutSeconds: -1 }],
    [{ scheme: 'exact', network: 'n', asset: 'a', amount: '1', payTo: 'p', extra: 'x' }],
    [{ scheme: 'exact', network: 'n', asset: 'a', amount: '1', payTo: 'p', extra: { name: 5 } }],
  ])('parseRequirements rejects %j', (value) => {
    expect(() => parseRequirements(value)).toThrow();
  });

  it('parsePolicy rejects a __proto__ key, oversized text and too many networks', () => {
    expect(() =>
      parsePolicy(
        JSON.parse('{"__proto__":{"x":1},"id":"p","version":"1","allowedNetworks":["eip155:84532"]}'),
      ),
    ).toThrow('unknown property');
    expect(() =>
      parsePolicy({ id: 'x'.repeat(300), version: '1', allowedNetworks: ['eip155:84532'] }),
    ).toThrow();
    expect(() =>
      parsePolicy({
        id: 'p',
        version: '1',
        allowedNetworks: Array.from({ length: 65 }, (_, i) => `eip155:${i + 1}`),
      }),
    ).toThrow();
  });
});

describe('hostile receipts fail closed', () => {
  const noChain = () => new RecordedChainReader([]);
  const good = async () => clone(await receiptFor(loadRecordedCase('accountable')));

  it('every real receipt built from the recorded cases is structurally valid', async () => {
    for (const c of loadRecordedCases()) expect(validateReceipt(await receiptFor(c))).toEqual([]);
  });

  it.each([
    ['null', () => null],
    ['a string', () => 'receipt'],
    ['an array', () => []],
    ['an empty object', () => ({})],
    ['a receipt without a body', (r: Receipt) => ({ v: r.v, id: r.id })],
    ['a body that is a string', (r: Receipt) => ({ ...r, body: 'x' })],
    ['an unknown top-level property', (r: Receipt) => ({ ...r, extra: 1 })],
    ['an unknown body property', (r: Receipt) => ({ ...r, body: { ...r.body, extra: 1 } })],
    ['a null payment', (r: Receipt) => ({ ...r, body: { ...r.body, payment: null } })],
    [
      'a numeric block height',
      (r: Receipt) => ({
        ...r,
        body: { ...r.body, chain: { ...r.body.chain, block: { ...r.body.chain!.block, height: 5 } } },
      }),
    ],
    [
      'a non-hex return value',
      (r: Receipt) => ({ ...r, body: { ...r.body, reads: [{ ...r.body.reads[0], returnHex: 'zz' }] } }),
    ],
    [
      'nine reads',
      (r: Receipt) => ({
        ...r,
        body: { ...r.body, reads: Array.from({ length: 9 }, () => r.body.reads[0]) },
      }),
    ],
    [
      'an oversized read',
      (r: Receipt) => ({
        ...r,
        body: { ...r.body, reads: [{ ...r.body.reads[0], returnHex: 'ab'.repeat(200_000) }] },
      }),
    ],
    ['an invalid policy', (r: Receipt) => ({ ...r, body: { ...r.body, policy: { id: 'p' } } })],
    [
      'a verdict whose decision contradicts its reason',
      (r: Receipt) => ({ ...r, body: { ...r.body, verdict: { decision: 'refuse', reason: 'accountable' } } }),
    ],
    [
      'a refusal detail on a reason that takes none',
      (r: Receipt) => ({
        ...r,
        body: { ...r.body, verdict: { decision: 'refuse', reason: 'key_revoked', detail: 'x' } },
      }),
    ],
    ['a malformed id', (r: Receipt) => ({ ...r, id: 'XYZ' })],
    ['a recorder signature of the wrong length', (r: Receipt) => ({ ...r, recorderSignature: '0x12' })],
  ])('rejects %s and replay reports it instead of throwing', async (_label, make) => {
    const mutated = make(await good());
    expect(validateReceipt(mutated).length).toBeGreaterThan(0);
    const report = await replay(mutated, { reader: noChain() });
    expect(report.ok).toBe(false);
    expect(report.checks[0]?.name).toBe('receipt.structure');
    expect(report.checks).toHaveLength(1);
  });

  it('a receipt with a __proto__ property is rejected as an unknown property and pollutes nothing', async () => {
    const hostile = JSON.parse(
      JSON.stringify(await good(), null, 0).replace('{"v":', '{"__proto__":{"polluted":true},"v":'),
    ) as unknown;
    expect(validateReceipt(hostile).length).toBeGreaterThan(0);
    expect((Object.prototype as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  // Fault injection: a reader that throws an error type the code does not expect. This proves the catch-all,
  // it does not stand in for the chain.
  it('a structurally valid receipt whose reader throws an unexpected error still yields a failed report', async () => {
    const receipt = await good();
    const exploding = new Proxy(noChain(), {
      get: () => () => {
        throw new TypeError('unexpected');
      },
    });
    const report = await replay(receipt, { reader: exploding });
    expect(report.ok).toBe(false);
  });
});
