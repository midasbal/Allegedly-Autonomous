// Read only: what a finalized transaction cost, in energy and in microCCD, and the price of energy at its block.
//
//   tsx scripts/fee-info.ts <transaction hash>
import { credentials } from '@grpc/grpc-js';
import { TransactionHash } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';

const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const status = await node.getBlockItemStatus(TransactionHash.fromHexString(process.argv[2]!));
if (status.status !== 'finalized') throw new Error(`status ${status.status}`);
const summary = status.outcome.summary as unknown as {
  energyCost: { value: bigint };
  cost: bigint;
  sender: { address: string };
  sponsor?: { sponsor: { address: string }; cost: { microCcdAmount: bigint } };
};
const rate = await node.getBlockChainParameters(status.outcome.blockHash);
console.log(
  JSON.stringify({
    block: status.outcome.blockHash.toString(),
    energyCost: summary.energyCost.value.toString(),
    senderCost: summary.cost.toString(),
    sponsorCost: summary.sponsor?.cost.microCcdAmount.toString() ?? null,
    microCcdPerEnergy: String(
      (
        rate as unknown as {
          microGTUPerEuro?: { numerator: bigint; denominator: bigint };
          euroPerEnergy?: { numerator: bigint; denominator: bigint };
        }
      ).microGTUPerEuro
        ? 'see raw'
        : 'n/a',
    ),
    rate: JSON.parse(
      JSON.stringify(
        {
          euroPerEnergy: (rate as unknown as Record<string, unknown>)['euroPerEnergy'],
          microGTUPerEuro: (rate as unknown as Record<string, unknown>)['microGTUPerEuro'],
        },
        (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
      ),
    ),
  }),
);
process.exit(0);
