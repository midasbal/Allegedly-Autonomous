import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFacilitatorApp, type FacilitatorLike } from '../src/facilitator.js';
import { DailyBudget } from '../src/public/budget.js';
import { PublicState } from '../src/public/state.js';

// The facilitator's daily gas budget on Base Sepolia, with the worst case reserved before it submits. The official scheme is
// replaced by a recording stand-in (test code only), as in facilitator.test.ts.
const PAYEE = '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f';
const HASH = `0x${'ab'.repeat(32)}`;
const WORST = 100_000_000_000_000n;
const requirements = (amount = '1000') => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount,
  payTo: PAYEE,
});
const body = (amount?: string) =>
  JSON.stringify({
    x402Version: 2,
    paymentPayload: { x402Version: 2, payload: {} },
    paymentRequirements: requirements(amount),
  });

async function rig(options: { maxPerDay: bigint; fee?: bigint | null; settleFails?: boolean }) {
  const calls: string[] = [];
  const state = await PublicState.open(mkdtempSync(join(tmpdir(), 'aa-gas-')));
  const budget = new DailyBudget(state, {
    key: 'gas',
    maxPerDay: options.maxPerDay,
    maxCountPerDay: 100,
    defaultWorstCase: WORST,
  });
  const facilitator: FacilitatorLike = {
    getSupported: () => ({ kinds: [] }),
    verify: async () => (calls.push('verify'), { isValid: true, payer: '0xPAYER' }),
    settle: async () => {
      calls.push('settle');
      if (options.settleFails === true)
        return {
          success: false,
          errorReason: 'insufficient_funds',
          transaction: '',
          network: 'eip155:84532',
        };
      return { success: true, transaction: HASH, network: 'eip155:84532', payer: '0xPAYER' };
    },
  };
  const app = createFacilitatorApp({
    facilitator,
    log: () => undefined,
    networks: ['eip155:84532'],
    maxAmount: 1000n,
    payToAllow: [PAYEE],
    evm: {
      budget,
      worstCase: WORST,
      feeOf: async () => (options.fee === undefined ? 1_700_000_000_000n : options.fee),
    },
  });
  const post = (path: string, text: string) =>
    app.request(path, { method: 'POST', body: text, headers: { 'content-type': 'application/json' } });
  return { app, post, calls, budget, state };
}

describe('the facilitator gas budget', () => {
  it('reserves the worst case, then records the real cost of the settlement', async () => {
    const r = await rig({ maxPerDay: 1_000_000_000_000_000n });
    const response = await r.post('/settle', body());
    expect(((await response.json()) as { success: boolean }).success).toBe(true);
    expect(r.calls).toEqual(['settle']);
    expect(r.budget.snapshot()).toMatchObject({ spent: '1700000000000', reserved: '0', count: 1 });
  });

  it('keeps the worst case as spent when the real cost cannot be read', async () => {
    const r = await rig({ maxPerDay: 1_000_000_000_000_000n, fee: null });
    await r.post('/settle', body());
    expect(r.budget.snapshot()).toMatchObject({ spent: WORST.toString(), reserved: '0' });
  });

  it('gives the reservation back when nothing was submitted', async () => {
    const r = await rig({ maxPerDay: 1_000_000_000_000_000n, settleFails: true });
    const response = await r.post('/settle', body());
    expect(((await response.json()) as { success: boolean }).success).toBe(false);
    expect(r.budget.snapshot()).toMatchObject({ spent: '0', reserved: '0', count: 0 });
  });

  it('refuses before it submits anything once the day cannot pay for another settlement', async () => {
    const r = await rig({ maxPerDay: WORST + 1n });
    expect(((await (await r.post('/settle', body())).json()) as { success: boolean }).success).toBe(true);
    // the first settled at 0.0000017 ETH; the day has WORST + 1 wei, so a second worst case no longer fits after the first's real cost
    const small = await rig({ maxPerDay: WORST - 1n });
    const refused = (await (await small.post('/settle', body())).json()) as {
      success: boolean;
      errorReason: string;
    };
    expect(refused).toMatchObject({ success: false, errorReason: 'gas_budget_exhausted' });
    expect(small.calls).toEqual([]);
  });

  it('does not verify a payment it could not pay to settle', async () => {
    const r = await rig({ maxPerDay: WORST - 1n });
    const verified = (await (await r.post('/verify', body())).json()) as {
      isValid: boolean;
      invalidReason: string;
    };
    expect(verified).toEqual({ isValid: false, invalidReason: 'gas_budget_exhausted' });
    expect(r.calls).toEqual([]);
  });

  it('settles at most the configured amount: a larger payment is refused at the edge', async () => {
    const r = await rig({ maxPerDay: 1_000_000_000_000_000n });
    const response = await r.post('/settle', body('1001'));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe('amount_not_served');
    expect(r.calls).toEqual([]);
  });

  it('a new UTC day starts a new budget', async () => {
    const state = await PublicState.open(mkdtempSync(join(tmpdir(), 'aa-gas-')));
    const clock = { now: Date.parse('2026-12-09T23:59:00Z') };
    const budget = new DailyBudget(state, {
      key: 'gas',
      maxPerDay: WORST,
      maxCountPerDay: 5,
      defaultWorstCase: WORST,
      now: () => clock.now,
    });
    budget.reserve()!.commit(null);
    expect(budget.available()).toBe(false);
    clock.now = Date.parse('2026-12-10T00:00:01Z');
    expect(budget.available()).toBe(true);
    expect(budget.snapshot()).toMatchObject({ day: '2026-12-10', spent: '0' });
  });
});
