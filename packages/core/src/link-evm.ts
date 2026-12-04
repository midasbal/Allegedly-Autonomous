import { createPublicClient, http } from 'viem';
import type { EvmCaller } from './link.js';

/**
 * An EvmCaller over an HTTP JSON-RPC endpoint.
 *
 * `pinnedBlock` asks the node for the block with the given tag (default `finalized`) and returns its number and hash; a block with no
 * hash is refused, because without a hash the reads cannot be tied to one block. Every `call` is an eth_call that names that block BY
 * ITS HASH (EIP-1898) with `requireCanonical: true`, so all the reads of one check hit the one block, and a block that is not on the
 * node's canonical chain is refused instead of read. The node is trusted: its answers are not signed.
 */
export function createEvmCaller(
  rpcUrl: string,
  blockTag: 'latest' | 'safe' | 'finalized' = 'finalized',
): EvmCaller {
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 15_000, retryCount: 2 }) });
  return {
    chainId: () => client.getChainId(),
    async pinnedBlock() {
      const block = await client.getBlock({ blockTag });
      if (typeof block.hash !== 'string' || !/^0x[0-9a-f]{64}$/.test(block.hash))
        throw new Error('the node returned a block with no hash');
      return { number: block.number.toString(), hash: block.hash };
    },
    async call({ to, data, blockHash }) {
      if (!/^0x[0-9a-f]{64}$/.test(blockHash))
        throw new Error('a call needs the 32-byte hash of the block to read at');
      const result = await client.request({
        method: 'eth_call',
        params: [
          { to: to as `0x${string}`, data: data as `0x${string}` },
          { blockHash, requireCanonical: true } as never,
        ],
      });
      if (typeof result !== 'string') throw new Error('the call returned no data');
      return result;
    },
  };
}
