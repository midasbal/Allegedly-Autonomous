import { describe, expect, it } from 'vitest';
import { CCD_NETWORK, readFacilitatorConfig, readSellerConfig } from '../src/config.js';

// The settings of the native rail are read strictly at start-up: a bad value is an error, never a default.
const SELLER = '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C';
const SPONSOR = '3XsqC5iqrX8fNJ4arWQBrxuQNmVQyUGoTRbisgiyKrobUB32A2';
const EVM = '0x000000000000000000000000000000000000dEaD';

const seller = (env: Record<string, string> = {}) =>
  readSellerConfig({ AA_SELLER_PAY_TO: EVM, AA_DATA_DIR: '/tmp/x', ...env });
const facilitator = (env: Record<string, string> = {}) =>
  readFacilitatorConfig({
    AA_FACILITATOR_KEY_FILE: '/tmp/k',
    AA_SELLER_PAY_TO: EVM,
    AA_CCD_SPONSOR_ADDRESS: SPONSOR,
    AA_CCD_SPONSOR_KEY_FILE: '/tmp/sponsor',
    AA_SELLER_CCD_PAY_TO: SELLER,
    ...env,
  });

describe('the seller settings of the native rail', () => {
  it('are off unless an account is named, and then default to one CCD offer', () => {
    expect(seller().ccd).toBeUndefined();
    expect(seller({ AA_SELLER_CCD_PAY_TO: SELLER }).ccd).toEqual({
      network: CCD_NETWORK,
      payTo: SELLER,
      offers: [{ asset: 'CCD', amount: '1000' }],
      maxTimeoutSeconds: 60,
    });
  });

  it('read a list of offers, one per asset', () => {
    expect(
      seller({ AA_SELLER_CCD_PAY_TO: SELLER, AA_SELLER_CCD_OFFERS: 'CCD:1000,EUDemo:10000' }).ccd?.offers,
    ).toEqual([
      { asset: 'CCD', amount: '1000' },
      { asset: 'EUDemo', amount: '10000' },
    ]);
  });

  it.each([
    ['an EVM address as the account', { AA_SELLER_CCD_PAY_TO: EVM }],
    ['an offer with no amount', { AA_SELLER_CCD_PAY_TO: SELLER, AA_SELLER_CCD_OFFERS: 'CCD' }],
    ['a zero amount', { AA_SELLER_CCD_PAY_TO: SELLER, AA_SELLER_CCD_OFFERS: 'CCD:0' }],
    ['an amount with a sign', { AA_SELLER_CCD_PAY_TO: SELLER, AA_SELLER_CCD_OFFERS: 'CCD:-5' }],
    ['the same asset twice', { AA_SELLER_CCD_PAY_TO: SELLER, AA_SELLER_CCD_OFFERS: 'CCD:1,CCD:2' }],
    ['an asset with a space', { AA_SELLER_CCD_PAY_TO: SELLER, AA_SELLER_CCD_OFFERS: 'CC D:1' }],
    ['a timeout over 600', { AA_SELLER_CCD_PAY_TO: SELLER, AA_SELLER_CCD_TIMEOUT: '601' }],
    ['a timeout under 10', { AA_SELLER_CCD_PAY_TO: SELLER, AA_SELLER_CCD_TIMEOUT: '9' }],
  ])('refuse %s', (_name, env) => {
    expect(() => seller(env)).toThrow();
  });
});

describe('the facilitator settings of the native rail', () => {
  it('are off without a sponsor key, and then the facilitator is EVM only', () => {
    const config = readFacilitatorConfig({ AA_FACILITATOR_KEY_FILE: '/tmp/k', AA_SELLER_PAY_TO: EVM });
    expect(config.ccd).toBeUndefined();
  });

  it('default to the seller as the only recipient and a cap; the reservation is not configured, it is derived from the chain', () => {
    const ccd = facilitator().ccd!;
    expect(ccd.payToAllow).toEqual([SELLER]);
    expect(ccd.maxAmount).toBe(100000n);
    // no total and no reservation here: the facilitator derives the worst case from the energy cap and the fee rate
    expect(ccd.budget).toEqual({ maxSettlements: 5 });
    expect(facilitator({ AA_CCD_SPONSOR_MAX_FEE_MICROCCD: '40000000' }).ccd!.budget).toEqual({
      maxTotalMicroCcd: 40_000_000n,
      maxSettlements: 5,
    });
    // the old fixed reservation setting is gone: setting it changes nothing
    expect(facilitator({ AA_CCD_SPONSOR_RESERVE_MICROCCD: '9000000' }).ccd!.budget).toEqual({
      maxSettlements: 5,
    });
    expect(ccd.node).toEqual({ host: 'grpc.testnet.concordium.com', port: 20000, useTls: true });
  });

  it.each([
    ['no recipient at all', { AA_SELLER_CCD_PAY_TO: '' }],
    ['a recipient that is not a Concordium account', { AA_CCD_PAY_TO_ALLOW: EVM }],
    ['"any" as the recipient', { AA_CCD_PAY_TO_ALLOW: 'any' }],
    ['a sponsor address that is not an account', { AA_CCD_SPONSOR_ADDRESS: EVM }],
    ['a node with no port', { AA_CCD_NODE: 'grpc.testnet.concordium.com' }],
    ['a zero cap', { AA_CCD_MAX_AMOUNT: '0' }],
    ['a budget that is not a number', { AA_CCD_SPONSOR_MAX_FEE_MICROCCD: 'lots' }],
    ['a settlement count with a fraction', { AA_CCD_SPONSOR_MAX_SETTLEMENTS: '1.5' }],
  ])('refuse %s', (_name, env) => {
    expect(() => facilitator(env)).toThrow();
  });
});
