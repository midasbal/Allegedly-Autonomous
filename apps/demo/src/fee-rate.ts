import { worstCaseFeeMicroCcd, type ChainReader } from '@allegedly-autonomous/core';

/**
 * The worst-case fee of one native settlement, for the sponsor's budget. It is the largest energy the gate lets a payment sign
 * (by kind: a CCD transfer or a token transfer) plus the base cost of a transaction, at the price of energy the chain reports,
 * with a margin for the price moving (`worstCaseFeeMicroCcd`). The price is read from the node and kept for `ttlMs`; a price
 * that cannot be read makes the function reject, and the facilitator then submits nothing.
 */
export function createWorstCaseFee(
  reader: Pick<ChainReader, 'energyRate'>,
  options: { ttlMs?: number; now?: () => number } = {},
): (asset: string) => Promise<bigint> {
  const ttl = options.ttlMs ?? 300_000;
  const now = options.now ?? Date.now;
  let cached: { at: number; rate: { numerator: string; denominator: string } } | undefined;
  return async (asset) => {
    if (reader.energyRate === undefined) throw new Error('this reader cannot read the energy rate');
    if (cached === undefined || now() - cached.at > ttl)
      cached = { at: now(), rate: await reader.energyRate() };
    return worstCaseFeeMicroCcd(asset === 'CCD' ? 'ccd' : 'plt', cached.rate);
  };
}
