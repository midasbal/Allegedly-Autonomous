// Measures what reading a second namespace adds to one resolution, against the live Concordium testnet, under the
// production pacer (minimum gap between node calls, unchanged). No payment is made and nothing is sent anywhere: the
// resolver is called directly with a real signed authorization that is never submitted.
//
//   v1  the single-namespace path (resolve, legacy eip155 only), which is what the gate did before this pass
//   v2  the two-namespace path (resolveV2, eip155:84532 then eip155), at one pinned finalized block
//
// The two paths alternate in one process, after the registry reads were warmed, so the node's speed on the day affects
// both alike. Each trial is timed from the call to the receipt body, and every reader call is counted.
//
//   tsx scripts/namespace-latency.ts [trials]
// Environment: AA_PAYER_KEY_FILE (a key file), AA_SELLER_PAY_TO.
import { privateKeyToAccount } from 'viem/accounts';
import {
  GrpcWebChainReader,
  TESTNET_REGISTRY,
  resolve,
  resolveV2,
  warmRegistryReads,
  type ChainReader,
  type ContractId,
  type DecodeArgs,
  type EncodeArgs,
  type Hex,
  type InvokeArgs,
} from '@allegedly-autonomous/core';
import { readKeyFile } from '../src/key-file.js';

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

async function signedPayment() {
  const nonce = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}` as Hex;
  const authorization = {
    from: account.address,
    to: requirements.payTo,
    value: requirements.amount,
    validAfter: '0',
    validBefore: String(Math.floor(Date.now() / 1000) + 600),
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
  return { x402Version: 2, accepted: requirements, payload: { authorization, signature } };
}

/** Counts every call the resolver makes on the reader, by method. */
function counting(inner: ChainReader, counts: Record<string, number>): ChainReader {
  const wrap =
    <A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      counts[name] = (counts[name] ?? 0) + 1;
      return fn(...args);
    };
  return {
    genesisHash: wrap('genesisHash', () => inner.genesisHash()),
    finalizedBlock: wrap('finalizedBlock', () => inner.finalizedBlock()),
    blockInfo: wrap('blockInfo', (h: string) => inner.blockInfo(h)),
    moduleRefAt: wrap('moduleRefAt', (c: ContractId, b: string) => inner.moduleRefAt(c, b)),
    encodeParameter: wrap('encodeParameter', (a: EncodeArgs) => inner.encodeParameter(a)),
    invoke: wrap('invoke', (a: InvokeArgs) => inner.invoke(a)),
    decodeReturn: wrap('decodeReturn', (a: DecodeArgs) => inner.decodeReturn(a)),
  };
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
};

const inner = new GrpcWebChainReader();
await warmRegistryReads(inner, TESTNET_REGISTRY);
const payment = await signedPayment();

const results: { v1: number[]; v2: number[] } = { v1: [], v2: [] };
const calls: { v1: Record<string, number>; v2: Record<string, number> } = { v1: {}, v2: {} };
for (let i = 0; i < trials; i++) {
  // alternate which path goes first, so neither always benefits from the other's warmed state
  const order = i % 2 === 0 ? (['v1', 'v2'] as const) : (['v2', 'v1'] as const);
  for (const path of order) {
    const counts: Record<string, number> = {};
    const reader = counting(inner, counts);
    const started = performance.now();
    if (path === 'v1') {
      await resolve({ paymentPayload: payment, requirements, reader });
    } else {
      await resolveV2({
        paymentPayload: payment,
        requirements,
        reader,
        policy: {
          id: 'default',
          version: '1',
          allowedNetworks: ['eip155:84532'],
          acceptNamespaces: ['eip155:84532', 'eip155'],
        },
      });
    }
    const ms = Math.round(performance.now() - started);
    results[path].push(ms);
    calls[path] = counts;
    console.log(JSON.stringify({ trial: i, path, ms, calls: counts }));
  }
}

const summary = (xs: number[]) => ({
  n: xs.length,
  median: median(xs),
  min: Math.min(...xs),
  max: Math.max(...xs),
});
console.log(
  JSON.stringify({
    summary: { v1: summary(results.v1), v2: summary(results.v2) },
    addedMedianMs: median(results.v2) - median(results.v1),
    callsPerResolution: calls,
    pacerMinGapMs: 100,
  }),
);
