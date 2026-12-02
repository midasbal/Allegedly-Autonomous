// The demo seller with the owner mandate on. Registry reads are the RECORDED ones for the demo agent; the metadata answers are
// constructed (packages/core/test/support/mandate-reader.ts). The live runs are the recorded evidence.
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, buildMandate, replay } from '@allegedly-autonomous/core';
import { RECEIPT_HEADER } from '@allegedly-autonomous/gate';
import { loadRecordedCase } from '../../../packages/core/test/support/fixtures.js';
import { asciiHex, withMandate } from '../../../packages/core/test/support/mandate-reader.js';
import { RecordedChainReader } from '../../../packages/core/test/support/recorded-reader.js';
import { schemaErrorsV2 } from '../../../packages/core/test/support/schema.js';
import { readSellerConfig } from '../src/config.js';
import { paymentHeaderFor, startSeller, type TestSeller } from './support.js';

const accountable = loadRecordedCase('accountable');
const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const sellers: TestSeller[] = [];
const start = async (...args: Parameters<typeof startSeller>): Promise<TestSeller> => {
  const seller = await startSeller(...args);
  sellers.push(seller);
  return seller;
};
afterEach(async () => {
  while (sellers.length > 0) await sellers.pop()!.cleanup();
});

const mandate = (max: number, exp = 1_900_000_000): string =>
  asciiHex(
    buildMandate({
      owner: OWNER,
      net: 'eip155:84532',
      asset: accountable.requirements.asset,
      max,
      payees: [accountable.requirements.payTo],
      exp,
    }),
  );

describe('the seller settings', () => {
  const base = { AA_SELLER_PAY_TO: `0x${'1'.repeat(40)}`, AA_DATA_DIR: '/tmp/x' };
  it('enforces an owner mandate by default, and takes off, enforce and require', () => {
    expect(readSellerConfig(base).mandate).toBe('enforce');
    for (const m of ['off', 'enforce', 'require'] as const)
      expect(readSellerConfig({ ...base, AA_MANDATE: m }).mandate).toBe(m);
  });
  it('refuses any other value', () => {
    expect(() => readSellerConfig({ ...base, AA_MANDATE: 'always' })).toThrow('AA_MANDATE');
  });
});

describe('a payment that breaks the owner mandate', () => {
  it('is refused with the field named, a receipt id, and no call to the facilitator, and the receipt replays', async () => {
    const s = await start(accountable, {
      reader: withMandate(new RecordedChainReader(accountable.calls), mandate(5000)),
      gate: { policy: { ...DEFAULT_POLICY, mandate: 'enforce' } },
    });
    const response = await s.app.request('/api/ping', {
      headers: { 'PAYMENT-SIGNATURE': await paymentHeaderFor(s.app, accountable) },
    });
    expect(response.status).toBe(402);
    expect(JSON.stringify(await response.json())).toContain('mandate_violation');
    const id = response.headers.get(RECEIPT_HEADER);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    // nothing reached /verify or /settle
    expect(s.facilitator.unexpected).toEqual([]);

    const receipt = await (await s.app.request(`/receipts/${id}`)).json();
    expect(receipt.body.verdict).toEqual({
      decision: 'refuse',
      reason: 'mandate_violation',
      detail: { field: 'max' },
    });
    expect(receipt.body.decoded.mandate.status).toBe('valid');
    expect(schemaErrorsV2(receipt)).toEqual([]);
    const report = await replay(receipt, {
      reader: withMandate(new RecordedChainReader(accountable.calls), mandate(5000)),
      recorderAccountability: false,
    });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
  });

  it('is refused for an expired mandate by the time of the pinned block, not the seller clock', async () => {
    // the seller's clock is the recorded case's; the mandate expired one second before the pinned block's slot time
    const slot = Math.floor(Date.parse('2026-12-01T21:58:49.809Z') / 1000);
    const s = await start(accountable, {
      reader: withMandate(new RecordedChainReader(accountable.calls), mandate(20000, slot - 1)),
      gate: { policy: { ...DEFAULT_POLICY, mandate: 'enforce' } },
    });
    const response = await s.app.request('/api/ping', {
      headers: { 'PAYMENT-SIGNATURE': await paymentHeaderFor(s.app, accountable) },
    });
    expect(response.status).toBe(402);
    const receipt = await (await s.app.request(`/receipts/${response.headers.get(RECEIPT_HEADER)}`)).json();
    expect(receipt.body.verdict.detail).toEqual({ field: 'expired' });
  });

  it('with the mandate off, the same payment is not refused for it', async () => {
    const s = await start(accountable, {
      reader: withMandate(new RecordedChainReader(accountable.calls), mandate(5000)),
    });
    const response = await s.app.request('/api/ping', {
      headers: { 'PAYMENT-SIGNATURE': await paymentHeaderFor(s.app, accountable) },
    });
    // the gate let it through, so the seller went on to the (test) facilitator, which answers only /supported
    expect(JSON.stringify(await response.text())).not.toContain('mandate_violation');
    expect(s.facilitator.unexpected.length).toBeGreaterThan(0);
  });
});
