// Measures what the module check and the cross-check add to one resolution, against the live Concordium testnet, under
// the production pacer (unchanged). Nothing is sent anywhere: the resolver is called directly with an authorization
// that is never submitted.
//
//   single      one TLS endpoint, no cross-check (the default configuration)
//   two         the TLS endpoint first and a plaintext second endpoint, cross-check off
//   crosscheck  the same two endpoints, cross-check on: the second node is asked for the pinned block
//
// The three alternate in one process, after a warm-up of each, so the node's speed on the day affects all alike.
//
//   tsx scripts/crosscheck-latency.ts [trials]
// Environment: AA_PAYER_KEY_FILE (a key file), AA_SELLER_PAY_TO.
import { privateKeyToAccount } from 'viem/accounts';
import {
  FailoverChainReader,
  NETWORK_CONFIGS,
  resolveV2,
  type EndpointConfig,
  type Hex,
  type ReceiptBodyV2,
} from '@allegedly-autonomous/core';
import { readKeyFile } from '../src/key-file.js';

// the testnet genesis from configuration, as every reader gets it
const expectedGenesis = NETWORK_CONFIGS.testnet.genesisHash;

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const trials = Number(process.argv[2] ?? '10');
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: USDC,
  amount: '1000',
  payTo: env('AA_SELLER_PAY_TO'),
  maxTimeoutSeconds: 600,
  extra: { name: 'USDC', version: '2' },
};
const account = privateKeyToAccount(await readKeyFile(env('AA_PAYER_KEY_FILE'), 'payer'));

const nonce = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}` as Hex;
const authorization = {
  from: account.address,
  to: requirements.payTo,
  value: requirements.amount,
  validAfter: '0',
  validBefore: String(Math.floor(Date.now() / 1000) + 900),
  nonce,
};
const signature = await account.signTypedData({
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
  message: {
    from: authorization.from,
    to: authorization.to as Hex,
    value: BigInt(authorization.value),
    validAfter: 0n,
    validBefore: BigInt(authorization.validBefore),
    nonce,
  },
});
const paymentPayload = { x402Version: 2, accepted: requirements, payload: { authorization, signature } };

const tlsEndpoint: EndpointConfig = { host: 'grpc.testnet.concordium.com', port: 20000, transport: 'tls' };
const plainEndpoint: EndpointConfig = {
  host: 'node.testnet.concordium.com',
  port: 20000,
  transport: 'plaintext',
  allowPlaintext: true,
};
const readers = {
  single: new FailoverChainReader({ expectedGenesis, endpoints: [tlsEndpoint] }),
  two: new FailoverChainReader({ expectedGenesis, endpoints: [tlsEndpoint, plainEndpoint] }),
  crosscheck: new FailoverChainReader({
    expectedGenesis,
    endpoints: [tlsEndpoint, plainEndpoint],
    crossCheck: true,
  }),
} as const;
type Mode = keyof typeof readers;
const modes: Mode[] = ['single', 'two', 'crosscheck'];

const run = async (mode: Mode): Promise<{ ms: number; body: ReceiptBodyV2 }> => {
  const started = performance.now();
  const { body } = await resolveV2({ paymentPayload, requirements, reader: readers[mode] });
  return { ms: Math.round(performance.now() - started), body };
};

// warm-up: schemas and genesis for every reader, and the second node's first connection
for (const mode of modes) await run(mode);

const results: Record<Mode, number[]> = { single: [], two: [], crosscheck: [] };
const verdicts: Record<Mode, string> = { single: '', two: '', crosscheck: '' };
for (let i = 0; i < trials; i++) {
  // rotate the order so no mode always goes first or last
  const order = [...modes.slice(i % 3), ...modes.slice(0, i % 3)];
  for (const mode of order) {
    const { ms, body } = await run(mode);
    results[mode].push(ms);
    verdicts[mode] = body.verdict.reason;
    console.log(
      JSON.stringify({
        trial: i,
        mode,
        ms,
        verdict: body.verdict.reason,
        nodes: body.chain?.nodes?.map(
          (n) => `${n.role}:${n.endpoint}${n.agreed === undefined ? '' : `:${n.agreed}`}`,
        ),
      }),
    );
  }
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
};
const summary = (xs: number[]) => ({
  n: xs.length,
  median: median(xs),
  min: Math.min(...xs),
  max: Math.max(...xs),
});
console.log(
  JSON.stringify({
    summary: {
      single: summary(results.single),
      two: summary(results.two),
      crosscheck: summary(results.crosscheck),
    },
    crossCheckAddedMedianMs: median(results.crosscheck) - median(results.two),
    verdicts,
    pacerMinGapMs: 100,
  }),
);
process.exit(0);
