import { createPublicClient, http } from 'viem';
import type { EvmCaller } from './link.js';

/**
 * An EvmCaller over an HTTP JSON-RPC endpoint. Every call of one check is made at the one block `pinnedBlock` reports, which is
 * the node's latest block when asked (`latest`, `safe` or `finalized`).
 */
export function createEvmCaller(
  rpcUrl: string,
  blockTag: 'latest' | 'safe' | 'finalized' = 'latest',
): EvmCaller {
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 15_000, retryCount: 2 }) });
  return {
    chainId: () => client.getChainId(),
    async pinnedBlock() {
      const block = await client.getBlock({ blockTag });
      return { number: block.number.toString(), hash: block.hash ?? '' };
    },
    async call({ to, data, blockNumber }) {
      const result = await client.call({
        to: to as `0x${string}`,
        data: data as `0x${string}`,
        blockNumber: BigInt(blockNumber),
      });
      if (result.data === undefined) throw new Error('the call returned no data');
      return result.data;
    },
  };
}
