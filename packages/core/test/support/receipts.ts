import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { finalizeReceipt, recorderFromAccount } from '../../src/receipt.js';
import { resolve } from '../../src/resolver.js';
import type { Receipt } from '../../src/types.js';
import type { RecordedCase } from './fixtures.js';
import { RecordedChainReader } from './recorded-reader.js';

export const recorderAccount = privateKeyToAccount(generatePrivateKey());

/** Builds a signed receipt from a recorded case, with the node replaced by the recorded responses. */
export async function receiptFor(c: RecordedCase, options: { sign?: boolean } = {}): Promise<Receipt> {
  const sign = options.sign ?? true;
  const { body } = await resolve({
    paymentPayload: c.paymentPayload,
    requirements: c.requirements,
    policy: c.policy,
    reader: new RecordedChainReader(c.calls),
    nowUnix: c.nowUnix,
    ...(sign ? { recorder: { address: recorderAccount.address } } : {}),
  });
  return finalizeReceipt(body, sign ? { recorder: recorderFromAccount(recorderAccount) } : {});
}
