// Read only: the CCD balance of accounts, and any protocol-level token balances they hold, at the last finalized block.
//
//   tsx scripts/balances.ts <address>...
import { credentials } from '@grpc/grpc-js';
import { AccountAddress } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';

const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
for (const address of process.argv.slice(2)) {
  const info = await node.getAccountInfo(AccountAddress.fromBase58(address));
  const tokens = (
    info as {
      accountTokens?: { id: { value: string }; state: { balance: { value: bigint; decimals: number } } }[];
    }
  ).accountTokens;
  console.log(
    JSON.stringify({
      address,
      microCcd: info.accountAmount.microCcdAmount.toString(),
      nonce: info.accountNonce.toString(),
      tokens: (tokens ?? []).map((t) => ({
        id: t.id.value,
        balance: t.state.balance.value.toString(),
        decimals: t.state.balance.decimals,
      })),
    }),
  );
}
process.exit(0);
