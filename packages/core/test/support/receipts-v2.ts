import { recorderFromAccount, finalizeReceiptV2 } from '../../src/receipt.js';
import { resolveV2 } from '../../src/resolver-v2.js';
import type { Policy } from '../../src/types.js';
import type { ReceiptV2 } from '../../src/types-v2.js';
import type { NamespaceCase, RecordedCase } from './fixtures.js';
import { recorderAccount } from './receipts.js';
import { RecordedChainReader } from './recorded-reader.js';

export { recorderAccount };

interface CaseLike {
  paymentPayload: unknown;
  requirements: RecordedCase['requirements'];
  policy: Policy;
  nowUnix: number;
  calls: RecordedCase['calls'];
}

/** Builds a signed receipt v2 from a recorded case, with the node replaced by the recorded responses. */
export async function receiptV2For(
  c: CaseLike | NamespaceCase,
  options: { sign?: boolean; policy?: Policy } = {},
): Promise<ReceiptV2> {
  const sign = options.sign ?? true;
  const { body } = await resolveV2({
    paymentPayload: c.paymentPayload,
    requirements: c.requirements,
    policy: options.policy ?? c.policy,
    reader: new RecordedChainReader(c.calls),
    nowUnix: c.nowUnix,
    ...(sign ? { recorder: { address: recorderAccount.address } } : {}),
  });
  return finalizeReceiptV2(body, sign ? { recorder: recorderFromAccount(recorderAccount) } : {});
}
