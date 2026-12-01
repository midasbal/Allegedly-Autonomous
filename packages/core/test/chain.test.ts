import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { GrpcWebChainReader } from '../src/chain/grpc-web-reader.js';
import { finalizeReceipt } from '../src/receipt.js';
import { replay } from '../src/replay.js';
import { resolve } from '../src/resolver.js';
import { REQUIREMENTS, baseAuthorization, newAccount, signAuthorization } from './support/payments.js';
import { schemaErrors } from './support/schema.js';

// Opt-in: these tests read the live Concordium testnet. Enable with AA_CHAIN_TESTS=1 and point
// AA_PAYER_KEY_FILE at the key file of an EVM key that is bound to a live agent.
const keyFile = process.env['AA_PAYER_KEY_FILE'];
const enabled = process.env['AA_CHAIN_TESTS'] === '1' && keyFile !== undefined;

async function livePayment(account: PrivateKeyAccount) {
  const nowUnix = Math.floor(Date.now() / 1000);
  const authorization = { ...baseAuthorization(account.address), validBefore: String(nowUnix + 60) };
  const signature = await signAuthorization(account, authorization);
  return {
    nowUnix,
    paymentPayload: { x402Version: 2, accepted: REQUIREMENTS, payload: { authorization, signature } },
  };
}

describe.skipIf(!enabled)('live Concordium testnet (opt-in)', () => {
  it('resolves a live bound key as accountable, and the receipt replays against the live chain', async () => {
    const account = privateKeyToAccount(readFileSync(keyFile!, 'utf8').trim() as `0x${string}`);
    const { nowUnix, paymentPayload } = await livePayment(account);
    const reader = new GrpcWebChainReader();
    const { verdict, body } = await resolve({ paymentPayload, requirements: REQUIREMENTS, reader, nowUnix });
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    const receipt = await finalizeReceipt(body);
    expect(schemaErrors(receipt)).toEqual([]);
    const report = await replay(receipt, { reader });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('refuses a key that was never bound', async () => {
    const { nowUnix, paymentPayload } = await livePayment(newAccount());
    const { verdict } = await resolve({
      paymentPayload,
      requirements: REQUIREMENTS,
      reader: new GrpcWebChainReader(),
      nowUnix,
    });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'key_not_bound' });
  });
});
