// Read only: the USDC balance (6 decimals) and the ETH balance of EVM addresses on Base Sepolia. Nothing is sent.
//
//   tsx scripts/evm-balance.ts <address>...
import { createPublicClient, formatEther, formatUnits, http, parseAbi } from 'viem';
import { baseSepolia } from 'viem/chains';

const USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const client = createPublicClient({ chain: baseSepolia, transport: http() });
for (const address of process.argv.slice(2)) {
  const [usdc, eth] = await Promise.all([
    client.readContract({
      address: USDC,
      abi: parseAbi(['function balanceOf(address) view returns (uint256)']),
      functionName: 'balanceOf',
      args: [address as `0x${string}`],
    }),
    client.getBalance({ address: address as `0x${string}` }),
  ]);
  console.log(JSON.stringify({ address, usdc: formatUnits(usdc, 6), eth: formatEther(eth) }));
}
process.exit(0);
