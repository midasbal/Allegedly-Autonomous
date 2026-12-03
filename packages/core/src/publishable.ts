import type { AnyReceipt } from './types-v2.js';

/**
 * Whether a receipt is safe to publish. A receipt holds the payer's signed authorization, which anyone could submit on chain
 * until it is settled or expires. So a receipt is public only once it has a settlement, or its authorization has expired (with a
 * minute of margin), or it holds no authorization. A seller's public list, and a dispute bundle, use exactly this rule.
 */
export function isPublishable(receipt: AnyReceipt, nowUnix: number): boolean {
  if (receipt.settlement !== undefined) return true;
  const payment = receipt.body.payment;
  if (payment.payloadKind === 'ccd-exact-sponsored-v1') {
    // a native payment's transaction needs the sponsor's signature before anyone can submit it, so it is a weaker secret than an
    // EVM authorization, but the same rule is kept: public once settled, or once its own expiry has passed (with a minute)
    if (payment.transaction === null) return true;
    const expiry = Number(payment.transaction.expiry);
    return Number.isSafeInteger(expiry) && expiry + 60 < nowUnix;
  }
  const authorization = payment.authorization;
  if (authorization === null) return true;
  const validBefore = Number(authorization.validBefore);
  return Number.isSafeInteger(validBefore) && validBefore + 60 < nowUnix;
}
