import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTHORIZATION_USED_TOPIC, confirmAuthorizationUsed } from '../src/settlement.js';
import { FIXTURES_DIR } from './support/fixtures.js';

// RECORDED from Base Sepolia: the receipt of a real x402 settlement made through the public facilitator.
const tx = JSON.parse(
  readFileSync(resolve(FIXTURES_DIR, 'recorded/base-sepolia-settlement.json'), 'utf8'),
) as {
  payer: string;
  asset: string;
  status: string;
  logs: { address: string; topics: string[] }[];
};
const used = tx.logs.find((l) => l.topics[0] === AUTHORIZATION_USED_TOPIC)!;
const nonce = used.topics[2]!;

describe('settlement check against a recorded real Base Sepolia transaction', () => {
  it('the AuthorizationUsed topic computed here equals the topic in the real log', () => {
    expect(used).toBeDefined();
    expect(AUTHORIZATION_USED_TOPIC).toBe(
      '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5',
    );
  });

  it('confirms the authorizer and nonce that the token recorded', () => {
    expect(confirmAuthorizationUsed(tx, { asset: tx.asset, from: tx.payer, nonce })).toEqual({
      ok: true,
      detail: 'the token emitted AuthorizationUsed for this authorizer and nonce',
    });
  });

  it.each([
    ['a different nonce', { nonce: `0x${'00'.repeat(32)}` }],
    ['a different payer', { from: '0x000000000000000000000000000000000000dEaD' }],
    ['a different token', { asset: '0x000000000000000000000000000000000000dEaD' }],
  ])('does not confirm %s', (_label, change) => {
    const result = confirmAuthorizationUsed(tx, { asset: tx.asset, from: tx.payer, nonce, ...change });
    expect(result.ok).toBe(false);
  });

  it('does not confirm a transaction that did not succeed', () => {
    expect(
      confirmAuthorizationUsed({ ...tx, status: 'reverted' }, { asset: tx.asset, from: tx.payer, nonce }).ok,
    ).toBe(false);
  });
});
