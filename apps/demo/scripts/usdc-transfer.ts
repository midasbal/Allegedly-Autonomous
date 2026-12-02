// Moves test USDC on Base Sepolia from the demo payer key to another address, as an EIP-3009 transferWithAuthorization:
// the payer key signs the authorization, and the FACILITATOR account submits it and pays the gas (the payer key holds no
// ETH). Testnet only. It moves at most 5 USDC, and it sends nothing unless --send is given: without it, it signs, asks the
// node to simulate the call, and prints what it would do.
//
//   tsx scripts/usdc-transfer.ts --payer-key-file <path> --facilitator-key-file <path> --to <0x address> --amount <atomic units> [--send]
//
// Key files are read, never printed. Addresses, balances and the transaction hash, which are public, are.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createPublicClient, createWalletClient, http, parseSignature } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

const { values } = parseArgs({
  options: {
    'payer-key-file': { type: 'string' },
    'facilitator-key-file': { type: 'string' },
    to: { type: 'string' },
    amount: { type: 'string' },
    send: { type: 'boolean' },
    rpc: { type: 'string' },
  },
});
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as const;
/** The most this script ever moves: 5 USDC, six decimals. */
const CAP = 5_000_000n;
const need = (v: string | undefined, name: string): string => {
  if (v === undefined) throw new Error(`give ${name}`);
  return v;
};
const to = need(values.to, '--to');
if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error('--to must be an EVM address');
const amountText = need(values.amount, '--amount');
if (!/^[1-9][0-9]{0,18}$/.test(amountText))
  throw new Error('--amount must be a positive integer in atomic units');
const amount = BigInt(amountText);
if (amount > CAP) throw new Error(`--amount is above the cap of ${CAP} atomic units (5 USDC)`);

const keyOf = (path: string): `0x${string}` => {
  const text = readFileSync(path, 'utf8').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(text))
    throw new Error('a key file must hold one 0x-prefixed 32-byte hex key');
  return text as `0x${string}`;
};
const payer = privateKeyToAccount(keyOf(need(values['payer-key-file'], '--payer-key-file')));
const facilitator = privateKeyToAccount(
  keyOf(need(values['facilitator-key-file'], '--facilitator-key-file')),
);
if (to.toLowerCase() === payer.address.toLowerCase()) throw new Error('--to is the payer itself');

const transport = http(values.rpc ?? 'https://sepolia.base.org');
const publicClient = createPublicClient({ chain: baseSepolia, transport });
const wallet = createWalletClient({ account: facilitator, chain: baseSepolia, transport });

const abi = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'a', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'transferWithAuthorization',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' },
      { name: 'validBefore', type: 'uint256' },
      { name: 'nonce', type: 'bytes32' },
      { name: 'v', type: 'uint8' },
      { name: 'r', type: 'bytes32' },
      { name: 's', type: 'bytes32' },
    ],
    outputs: [],
  },
] as const;
const balance = (who: `0x${string}`): Promise<bigint> =>
  publicClient.readContract({ address: USDC, abi, functionName: 'balanceOf', args: [who] });

const before = { payer: await balance(payer.address), to: await balance(to as `0x${string}`) };
if (before.payer < amount)
  throw new Error(`the payer holds ${before.payer} atomic units, less than ${amount}`);
const gas = await publicClient.getBalance({ address: facilitator.address });
console.log(
  JSON.stringify({
    stage: 'before',
    payer: payer.address,
    facilitator: facilitator.address,
    to,
    amount: amountText,
    balances: { payer: String(before.payer), to: String(before.to) },
    facilitatorWei: String(gas),
  }),
);

const now = Math.floor(Date.now() / 1000);
const nonce = `0x${randomBytes(32).toString('hex')}` as const;
const authorization = {
  from: payer.address,
  to: to as `0x${string}`,
  value: amount,
  validAfter: 0n,
  validBefore: BigInt(now + 300),
  nonce,
};
const signature = await payer.signTypedData({
  domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: USDC },
  types: {
    TransferWithAuthorization: [
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' },
      { name: 'validBefore', type: 'uint256' },
      { name: 'nonce', type: 'bytes32' },
    ],
  },
  primaryType: 'TransferWithAuthorization',
  message: authorization,
});
const { v, r, s } = parseSignature(signature);
const args = [
  authorization.from,
  authorization.to,
  authorization.value,
  authorization.validAfter,
  authorization.validBefore,
  authorization.nonce,
  Number(v),
  r,
  s,
] as const;

// the node simulates the call as the facilitator first; a transfer it would revert is never sent
const simulation = await publicClient.simulateContract({
  account: facilitator,
  address: USDC,
  abi,
  functionName: 'transferWithAuthorization',
  args,
});
console.log(
  JSON.stringify({
    stage: 'simulated',
    outcome: 'the node would accept it',
    gasEstimate: String(simulation.request.gas ?? 'n/a'),
  }),
);
if (values.send !== true) {
  console.log(JSON.stringify({ stage: 'not sent', why: 'run again with --send to submit it' }));
  process.exit(0);
}
const hash = await wallet.writeContract(simulation.request);
const receipt = await publicClient.waitForTransactionReceipt({ hash });
const after = { payer: await balance(payer.address), to: await balance(to as `0x${string}`) };
console.log(
  JSON.stringify({
    stage: 'sent',
    transaction: hash,
    status: receipt.status,
    block: String(receipt.blockNumber),
    balances: { payer: String(after.payer), to: String(after.to) },
  }),
);
if (receipt.status !== 'success') process.exit(1);
