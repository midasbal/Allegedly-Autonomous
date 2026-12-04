// The ERC-8004 side of the link, on Base Sepolia: register an agent from the facilitator account, set its agent wallet to the demo
// agent's key (which signs the consent OFFLINE and needs no ETH), and set its tokenURI. Every step simulates first (eth_call, nothing
// sent) and only sends with --send. At most MAX_SENDS transactions are ever sent: the count is kept in a file.
//
//   node --import tsx scripts/erc8004-link.ts register            [--send]
//   node --import tsx scripts/erc8004-link.ts set-wallet <agentId> [--send]
//   node --import tsx scripts/erc8004-link.ts set-uri <agentId> <url> [--send]
//
// Keys are read from files (AA_FACILITATOR_KEY_FILE, AA_AGENT_KEY_FILE; no defaults) and never printed. The count of sends is
// kept in AA_ERC8004_TX_LOG (default ./evidence-out/base-sepolia-txs.jsonl).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createPublicClient, createWalletClient, http, parseAbi, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

const REGISTRY = '0x8004A818BFB912233c491871b3d84c89A494BD9e' as const;
const MAX_SENDS = 3;
const LOG = process.env['AA_ERC8004_TX_LOG'] ?? resolve('evidence-out/base-sepolia-txs.jsonl');
const RPC = process.env['AA_EVM_RPC_URL'] || 'https://sepolia.base.org';
const abi = parseAbi([
  'function register() returns (uint256 agentId)',
  'function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes signature)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function ownerOf(uint256 agentId) view returns (address)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
  'function tokenURI(uint256 agentId) view returns (string)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
]);

const requiredEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const keyFrom = (path: string): `0x${string}` => {
  const text = readFileSync(path, 'utf8').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(text)) throw new Error('a key file must hold one 0x-prefixed 32-byte key');
  return text as `0x${string}`;
};
const facilitator = privateKeyToAccount(keyFrom(requiredEnv('AA_FACILITATOR_KEY_FILE')));
const publicClient = createPublicClient({ chain: baseSepolia, transport: http(RPC) });
const wallet = createWalletClient({ account: facilitator, chain: baseSepolia, transport: http(RPC) });

const sendsSoFar = (): number =>
  existsSync(LOG)
    ? readFileSync(LOG, 'utf8')
        .split('\n')
        .filter((l) => l.includes('"sent":true')).length
    : 0;
const note = (entry: Record<string, unknown>): void => {
  mkdirSync(dirname(LOG), { recursive: true, mode: 0o700 });
  appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
};

const [command, first, second] = process.argv.slice(2).filter((a) => a !== '--send');
const send = process.argv.includes('--send');

/** Simulates a call (eth_call) and, with --send and budget left, sends it and waits for the receipt. */
async function run(
  step: string,
  request: Record<string, unknown>,
): Promise<{
  hash: `0x${string}` | null;
  receipt?: Awaited<ReturnType<typeof publicClient.waitForTransactionReceipt>>;
}> {
  const simulated = await publicClient.simulateContract({
    account: facilitator,
    address: REGISTRY,
    abi,
    ...request,
  } as never);
  console.log(
    `${step}: simulation ok (gas estimate ${String((simulated as { request: { gas?: bigint } }).request.gas ?? 'n/a')}); nothing sent`,
  );
  if (!send) return { hash: null };
  if (sendsSoFar() >= MAX_SENDS)
    throw new Error(`the budget of ${MAX_SENDS} Base Sepolia transactions is spent`);
  note({ step, at: new Date().toISOString(), sent: true, from: facilitator.address });
  const hash = await wallet.writeContract((simulated as unknown as { request: never }).request);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  note({
    step,
    hash,
    status: receipt.status,
    block: receipt.blockNumber.toString(),
    gasUsed: receipt.gasUsed.toString(),
    feeWei: (receipt.gasUsed * receipt.effectiveGasPrice).toString(),
  });
  console.log(
    `${step}: ${receipt.status} ${hash} block ${receipt.blockNumber} fee ${(receipt.gasUsed * receipt.effectiveGasPrice).toString()} wei`,
  );
  return { hash, receipt };
}

if (command === 'register') {
  const { receipt } = await run('register', { functionName: 'register', args: [] });
  if (receipt !== undefined) {
    const events = parseEventLogs({ abi, logs: receipt.logs, eventName: 'Registered' });
    console.log('agentId', events[0]?.args.agentId.toString());
  }
} else if (command === 'set-wallet' && first !== undefined) {
  const agentId = BigInt(first);
  const agent = privateKeyToAccount(keyFrom(requiredEnv('AA_AGENT_KEY_FILE')));
  const owner = await publicClient.readContract({
    address: REGISTRY,
    abi,
    functionName: 'ownerOf',
    args: [agentId],
  });
  if (owner.toLowerCase() !== facilitator.address.toLowerCase())
    throw new Error('the facilitator is not the owner of that agent');
  // the contract wants block.timestamp <= deadline <= block.timestamp + 300: take the chain's own time, not this machine's
  const latest = await publicClient.getBlock({ blockTag: 'latest' });
  const deadline = latest.timestamp + 200n;
  // the NEW WALLET signs, offline. The signed owner is the agent's current ERC-721 owner (the facilitator), not the wallet.
  const signature = await agent.signTypedData({
    domain: {
      name: 'ERC8004IdentityRegistry',
      version: '1',
      chainId: baseSepolia.id,
      verifyingContract: REGISTRY,
    },
    types: {
      AgentWalletSet: [
        { name: 'agentId', type: 'uint256' },
        { name: 'newWallet', type: 'address' },
        { name: 'owner', type: 'address' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'AgentWalletSet',
    message: { agentId, newWallet: agent.address, owner, deadline },
  });
  console.log(
    `wallet consent signed offline by ${agent.address} (${(signature.length - 2) / 2} bytes), deadline ${deadline}`,
  );
  await run('set-wallet', {
    functionName: 'setAgentWallet',
    args: [agentId, agent.address, deadline, signature],
  });
} else if (command === 'set-uri' && first !== undefined && second !== undefined) {
  if (!/^https:\/\/[^\s]+$/.test(second)) throw new Error('the URI must be an https URL');
  await run('set-uri', { functionName: 'setAgentURI', args: [BigInt(first), second] });
} else {
  throw new Error('usage: register | set-wallet <agentId> | set-uri <agentId> <url>   [--send]');
}
const sends = sendsSoFar();
console.log(`Base Sepolia transactions sent so far: ${sends} of ${MAX_SENDS}`);
