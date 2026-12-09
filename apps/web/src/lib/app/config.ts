// What the app needs to know about the two chains. No secret here: addresses, hashes and public URLs.

/** The genesis hash of Concordium testnet. The wallet must be on this chain and the node must report it. */
export const TESTNET_GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

/** The public Concordium testnet node, read through grpc-web, directly from the browser. */
export const CCD_NODE = { baseUrl: 'https://grpc.testnet.concordium.com', port: 20000 } as const;

export const BASE_SEPOLIA = {
  chainId: 84532,
  chainIdHex: '0x14a34',
  name: 'Base Sepolia',
  rpc: 'https://sepolia.base.org',
  explorer: 'https://sepolia.basescan.org',
  /** Circle's USDC on Base Sepolia (6 decimals). */
  usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
} as const;

/** The namespace under which the agent's key is bound: the CAIP-2 id of Base Sepolia. */
export const BINDING_NAMESPACE = 'eip155:84532';

/** The price of one paid call, in USDC atomic units (0.001 USDC). */
export const PAYMENT_AMOUNT = 1000n;

/** The site's own forwarding to the service: the only address the browser calls for the backend. */
export const API_BASE = '/api/aa';

/** The first path segment of the same-origin relay to the Concordium node (the server side is lib/node-relay.ts). */
export const RELAY_NAME = 'node-relay';

export const ccdTxUrl = (hash: string): string => `https://ccdexplorer.io/testnet/transaction/${hash}`;
export const baseTxUrl = (hash: string): string => `${BASE_SEPOLIA.explorer}/tx/${hash}`;
export const CIRCLE_FAUCET = 'https://faucet.circle.com';
