import { describe, expect, it } from 'vitest';
import { createFacilitatorApp, sponsorFeeOf, type FacilitatorLike } from '../src/facilitator.js';
import { CCD_NETWORK, NETWORK } from '../src/config.js';
import { silentLogger } from '../src/log.js';
import { SponsorBudget } from '../src/sponsor-budget.js';

// The facilitator service's edge on the native Concordium rail: who may be paid, how much, and how many fees the sponsor will
// carry. The scheme behind it is a stub that counts what reaches it.
const SELLER = '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C';
const OTHER = '3XsqC5iqrX8fNJ4arWQBrxuQNmVQyUGoTRbisgiyKrobUB32A2';
const HASH = 'ab'.repeat(32);

function rig(
  options: {
    budget?: Partial<ConstructorParameters<typeof SponsorBudget>[0]>;
    fee?: bigint | null;
    settleResult?: unknown;
    rateUnreadable?: boolean;
  } = {},
) {
  const reached = { verify: 0, settle: 0 };
  const stub: FacilitatorLike = {
    getSupported: () => ({
      kinds: [
        { x402Version: 2, scheme: 'exact', network: CCD_NETWORK, extra: { feePayer: OTHER } },
        { x402Version: 2, scheme: 'exact', network: NETWORK },
        { x402Version: 2, scheme: 'exact', network: 'eip155:8453' },
        { x402Version: 2, scheme: 'exact', network: 'ccd:9dd9ca4d19e9393877d2c44b70f89acb' },
      ],
      extensions: [],
      signers: {},
    }),
    verify: async () => (reached.verify++, { isValid: true }),
    settle: async () => (
      reached.settle++,
      options.settleResult ?? { success: true, transaction: HASH, network: CCD_NETWORK }
    ),
  };
  const budget = new SponsorBudget({
    maxTotalMicroCcd: 30_000n,
    maxSettlements: 10,
    reservePerSettlementMicroCcd: 10_000n,
    ...options.budget,
  });
  const app = createFacilitatorApp({
    facilitator: stub,
    log: silentLogger,
    networks: [NETWORK],
    ccd: {
      network: CCD_NETWORK,
      payToAllow: [SELLER],
      maxAmount: 5_000n,
      sponsor: budget,
      // a token transfer may carry more energy than a CCD one, so its worst case is larger (the real one is derived, see
      // worstCaseFeeMicroCcd); a rate that cannot be read rejects
      worstCaseFee: async (asset) => {
        if (options.rateUnreadable) throw new Error('no rate');
        return asset === 'CCD' ? 10_000n : 12_000n;
      },
      feeOf: async () => (options.fee === undefined ? 1_700n : options.fee),
    },
  });
  const post = (path: string, requirements: Record<string, unknown>) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        paymentPayload: { x402Version: 2, payload: {} },
        paymentRequirements: requirements,
      }),
    });
  const requirements = (over: Record<string, unknown> = {}) => ({
    scheme: 'exact',
    network: CCD_NETWORK,
    asset: 'CCD',
    amount: '1000',
    payTo: SELLER,
    ...over,
  });
  return { app, post, requirements, reached, budget };
}

describe('the native rail at the facilitator edge', () => {
  it('advertises the native network and the EVM one it was given, and no other, with the fee payer', async () => {
    const { app } = rig();
    const supported = (await (await app.request('/supported')).json()) as {
      kinds: { network: string; extra?: unknown }[];
    };
    expect(supported.kinds.map((k) => k.network)).toEqual([CCD_NETWORK, NETWORK]);
    expect(supported.kinds[0]?.extra).toEqual({ feePayer: OTHER });
  });

  it.each(['/verify', '/settle'])('serves only listed recipients on %s, compared exactly', async (path) => {
    const { post, requirements, reached } = rig();
    expect((await post(path, requirements({ payTo: OTHER }))).status).toBe(403);
    // a base58 address is case sensitive: the same letters in another case is another account
    // (another case is either not a valid base58 address, 400, or another account that is not listed, 403)
    expect([400, 403]).toContain((await post(path, requirements({ payTo: SELLER.toLowerCase() }))).status);
    expect([400, 403]).toContain((await post(path, requirements({ payTo: SELLER.toUpperCase() }))).status);
    expect(
      (await post(path, requirements({ payTo: '0x000000000000000000000000000000000000dEaD' }))).status,
    ).toBe(400);
    expect(reached).toEqual({ verify: 0, settle: 0 });
  });

  it.each(['/verify', '/settle'])('caps the amount on %s, whatever the asset', async (path) => {
    const { post, requirements, reached } = rig();
    expect((await post(path, requirements({ amount: '5001' }))).status).toBe(400);
    expect((await post(path, requirements({ amount: '1e3' }))).status).toBe(400);
    expect((await post(path, requirements({ amount: '-1' }))).status).toBe(400);
    expect(reached).toEqual({ verify: 0, settle: 0 });
    expect((await post(path, requirements({ amount: '5000' }))).status).toBe(200);
  });

  it('keeps the EVM rail on its own rules: an EVM allow-list does not serve a native recipient, and the native cap is not the EVM cap', async () => {
    const { post, reached } = rig();
    const evm = {
      scheme: 'exact',
      network: NETWORK,
      asset: '0x0',
      amount: '100000',
      payTo: '0x000000000000000000000000000000000000dEaD',
    };
    expect((await post('/verify', evm)).status).toBe(200);
    expect((await post('/verify', { ...evm, amount: '100001' })).status).toBe(400);
    expect(reached.verify).toBe(1);
  });

  it('refuses a network it does not serve', async () => {
    const { post, requirements } = rig();
    expect(
      (await post('/verify', requirements({ network: 'ccd:9dd9ca4d19e9393877d2c44b70f89acb' }))).status,
    ).toBe(400);
  });
});

describe('the sponsor fee budget', () => {
  it('records what each settlement really cost, read back from the node', async () => {
    const { post, requirements, budget } = rig();
    const response = await post('/settle', requirements());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, transaction: HASH });
    expect(budget.snapshot()).toMatchObject({ spentMicroCcd: '1700', reservedMicroCcd: '0', settlements: 1 });
  });

  it('keeps the worst case when the cost cannot be read', async () => {
    const { post, requirements, budget } = rig({ fee: null });
    await post('/settle', requirements());
    expect(budget.snapshot().spentMicroCcd).toBe('10000');
  });

  it('refuses a settlement past the fee budget without handing it to the scheme, and verify says why', async () => {
    // 30000 microCCD with 10000 reserved per settlement and a cost never read: three settlements, then no more
    const { post, requirements, reached, budget } = rig({ fee: null });
    for (let i = 0; i < 3; i++) expect((await post('/settle', requirements())).status).toBe(200);
    expect(reached.settle).toBe(3);
    expect(budget.snapshot().exhausted).toBe(true);
    const refused = await post('/settle', requirements());
    expect(await refused.json()).toMatchObject({
      success: false,
      errorReason: 'sponsor_budget_exhausted',
      transaction: '',
    });
    expect(reached.settle).toBe(3);
    const verify = await post('/verify', requirements());
    expect(await verify.json()).toEqual({ isValid: false, invalidReason: 'sponsor_budget_exhausted' });
    expect(reached.verify).toBe(0);
  });

  it('refuses past the settlement count even when the money would allow more', async () => {
    const { post, requirements, reached } = rig({
      budget: { maxSettlements: 1, maxTotalMicroCcd: 1_000_000n },
    });
    expect((await post('/settle', requirements())).status).toBe(200);
    expect(await (await post('/settle', requirements())).json()).toMatchObject({
      errorReason: 'sponsor_budget_exhausted',
    });
    expect(reached.settle).toBe(1);
  });

  it('gives back the reservation of a settlement that submitted nothing, and keeps it for one that did and failed', async () => {
    const none = rig({
      settleResult: { success: false, errorReason: 'invalid', transaction: '', network: CCD_NETWORK },
    });
    await none.post('/settle', none.requirements());
    expect(none.budget.snapshot()).toMatchObject({
      settlements: 0,
      spentMicroCcd: '0',
      reservedMicroCcd: '0',
    });
    const failed = rig({
      settleResult: {
        success: false,
        errorReason: 'transaction_failed',
        transaction: HASH,
        network: CCD_NETWORK,
      },
    });
    await failed.post('/settle', failed.requirements());
    expect(failed.budget.snapshot()).toMatchObject({ settlements: 1, spentMicroCcd: '1700' });
  });

  it('never lets settlements in flight carry the spend past the budget', async () => {
    // four settlements asked at once with room for three: the reservation is taken first, in the settle queue
    const { post, requirements, reached } = rig({ fee: null });
    const answers = await Promise.all(Array.from({ length: 4 }, () => post('/settle', requirements())));
    expect(answers.every((a) => a.status === 200)).toBe(true);
    expect(reached.settle).toBe(3);
  });
});

describe('the reservation is the derived worst case of the asset, per settlement', () => {
  it('reserves what the worst-case function says for each asset, and a token settlement needs more room than a CCD one', async () => {
    // 11,000 microCCD of room: a CCD settlement (worst case 10,000) fits, a token one (12,000) does not
    const { post, requirements, reached, budget } = rig({
      fee: null,
      budget: { maxTotalMicroCcd: 11_000n },
    });
    const token = await post('/settle', requirements({ asset: 'EUDemo' }));
    expect(await token.json()).toMatchObject({ success: false, errorReason: 'sponsor_budget_exhausted' });
    expect(reached.settle).toBe(0);
    const ccd = await post('/settle', requirements());
    expect(await ccd.json()).toMatchObject({ success: true });
    // with the cost unread, the worst case that was reserved is what is recorded as spent
    expect(budget.snapshot().spentMicroCcd).toBe('10000');
  });

  it('submits nothing and says why when the price of energy cannot be read', async () => {
    const { post, requirements, reached, budget } = rig({ rateUnreadable: true });
    expect(await (await post('/settle', requirements())).json()).toMatchObject({
      success: false,
      errorReason: 'sponsor_fee_unknown',
    });
    expect(await (await post('/verify', requirements())).json()).toEqual({
      isValid: false,
      invalidReason: 'sponsor_fee_unknown',
    });
    expect(reached).toEqual({ verify: 0, settle: 0 });
    expect(budget.snapshot().settlements).toBe(0);
  });
});

describe('the fee read of a finalized settlement', () => {
  const record = (over: Record<string, unknown> = {}) => ({ finalized: true, cost: '5689316', ...over });

  it('is the cost of a finalized transaction, and nothing else is trusted as the sponsor’s fee', async () => {
    expect(await sponsorFeeOf({ transactionByHash: () => Promise.resolve(record()) }, HASH)).toBe(5_689_316n);
    // the node does not know it (the reader answers null for that): the reservation stays at its worst case
    expect(await sponsorFeeOf({ transactionByHash: () => Promise.resolve(null) }, HASH)).toBeNull();
    // in a block that is not final yet (the reader reports that as a record now): its cost is not taken
    expect(
      await sponsorFeeOf({ transactionByHash: () => Promise.resolve(record({ finalized: false })) }, HASH),
    ).toBeNull();
    expect(
      await sponsorFeeOf({ transactionByHash: () => Promise.resolve(record({ cost: null })) }, HASH),
    ).toBeNull();
    expect(await sponsorFeeOf({}, HASH)).toBeNull();
  });

  it('leaves a reader that cannot be read to the caller, which keeps the worst case', async () => {
    await expect(
      sponsorFeeOf({ transactionByHash: () => Promise.reject(new Error('node down')) }, HASH),
    ).rejects.toThrow('node down');
  });
});

describe('the budget itself', () => {
  it('rejects nonsense and counts commits and releases once', () => {
    expect(
      () => new SponsorBudget({ maxTotalMicroCcd: 1n, maxSettlements: 1, reservePerSettlementMicroCcd: 0n }),
    ).toThrow();
    expect(
      () => new SponsorBudget({ maxTotalMicroCcd: 1n, maxSettlements: -1, reservePerSettlementMicroCcd: 1n }),
    ).toThrow();
    const b = new SponsorBudget({
      maxTotalMicroCcd: 100n,
      maxSettlements: 5,
      reservePerSettlementMicroCcd: 40n,
    });
    const a = b.reserve()!;
    const c = b.reserve()!;
    expect(b.reserve()).toBeNull();
    a.commit(10n);
    a.commit(99n);
    c.release();
    c.release();
    expect(b.snapshot()).toMatchObject({ spentMicroCcd: '10', reservedMicroCcd: '0', settlements: 1 });
  });
});
