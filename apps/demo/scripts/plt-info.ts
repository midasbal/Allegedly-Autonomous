// Reads a protocol-level token (PLT) from the Concordium testnet node, read-only: its decimals, its module state (allow list,
// deny list, paused, mintable, burnable), its governance account, and, for the accounts named, their balance of it and whether
// the account is on the lists. Nothing is sent.
//
//   tsx scripts/plt-info.ts <token id> [<account address>...]
import { AccountAddress, Token, TokenId } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';

const [tokenId, ...accounts] = process.argv.slice(2);
if (!tokenId) throw new Error('usage: plt-info.ts <token id> [<account address>...]');
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const json = (v: unknown): unknown =>
  JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));

const info = await node.getTokenInfo(TokenId.fromString(tokenId));
console.log(JSON.stringify({ tokenId: String(info.id), state: json(info.state) }, null, 2));
const token = await Token.fromId(node, TokenId.fromString(tokenId));
for (const address of accounts) {
  const account = AccountAddress.fromBase58(address);
  const balance = await Token.balanceOf(token, account);
  const ccd = (await node.getAccountInfo(account)).accountAmount.microCcdAmount;
  const held = (await node.getAccountInfo(account)).accountTokens ?? [];
  console.log(
    JSON.stringify({
      account: address,
      balance: balance === undefined ? null : json(balance),
      ccdMicro: ccd.toString(),
      tokenStateOnAccount: json(
        (held as { id?: unknown; state?: unknown }[]).find((t) => String(t.id) === tokenId) ?? null,
      ),
    }),
  );
}
process.exit(0);
