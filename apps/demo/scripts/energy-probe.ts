// Offline: the executionEnergyAmount the SDK signs for a sponsored CCD transfer and for a sponsored protocol-level token
// transfer (one operation, with and without a long amount). No node is read and nothing is sent.
//
//   tsx scripts/energy-probe.ts
import { buildSponsoredTx, throwawayAccount } from '../../../packages/core/test/support/ccd-tx.js';

const sender = throwawayAccount();
const sponsor = throwawayAccount();
const seller = throwawayAccount();
for (const [label, extra, amount] of [
  ['ccd', {}, 1000n],
  ['ccd large amount', {}, 10n ** 15n],
  ['plt EUDemo', { tokenId: 'EUDemo' }, 10_000n],
  ['plt EUDemo large amount', { tokenId: 'EUDemo' }, 10n ** 15n],
] as const) {
  const built = await buildSponsoredTx({
    sender,
    sponsor: sponsor.address,
    payTo: seller.address,
    amount,
    expiry: 2_000_000_000,
    ...extra,
  });
  const header = (built.signedTransaction as { header: { executionEnergyAmount: unknown } }).header;
  console.log(`${label}: executionEnergyAmount ${String(header.executionEnergyAmount)}`);
}
process.exit(0);
