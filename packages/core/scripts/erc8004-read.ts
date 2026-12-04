// Read only (eth_call only): what the ERC-8004 IdentityRegistry on Base Sepolia says. Nothing is sent.
//   node --import tsx scripts/erc8004-read.ts info
//   node --import tsx scripts/erc8004-read.ts agent <agentId>
import { createPublicClient, http, parseAbi } from 'viem';
import { baseSepolia } from 'viem/chains';

export const IDENTITY_REGISTRY = '0x8004A818BFB912233c491871b3d84c89A494BD9e' as const;
const abi = parseAbi([
  'function getVersion() view returns (string)',
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)',
  'function ownerOf(uint256 agentId) view returns (address)',
  'function tokenURI(uint256 agentId) view returns (string)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
]);
const client = createPublicClient({
  chain: baseSepolia,
  transport: http(process.env['AA_EVM_RPC_URL'] || 'https://sepolia.base.org'),
});
const read = (functionName: string, args: readonly unknown[] = []) =>
  client.readContract({ address: IDENTITY_REGISTRY, abi, functionName, args } as never);

const [command, idArg] = process.argv.slice(2);
if (command === 'info') {
  console.log('chain id', await client.getChainId());
  console.log('code bytes', ((await client.getCode({ address: IDENTITY_REGISTRY })) ?? '0x').length / 2 - 1);
  for (const fn of ['getVersion', 'name', 'symbol'] as const) console.log(fn, await read(fn));
  console.log(
    'eip712Domain',
    JSON.stringify(await read('eip712Domain'), (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    ),
  );
} else if (command === 'balance' && idArg !== undefined) {
  // the ETH balance of an address (here idArg is an address), in wei and ETH
  const wei = await client.getBalance({ address: idArg as `0x${string}` });
  console.log('balance wei', wei.toString(), 'ETH', Number(wei) / 1e18);
} else if (command === 'agent' && idArg !== undefined) {
  const id = BigInt(idArg);
  for (const fn of ['ownerOf', 'tokenURI', 'getAgentWallet'] as const) {
    try {
      console.log(fn, await read(fn, [id]));
    } catch (error) {
      console.log(fn, 'reverted:', error instanceof Error ? error.message.split('\n')[0] : 'error');
    }
  }
} else {
  throw new Error('usage: info | agent <agentId>');
}
