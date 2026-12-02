// Measures the latency of the first payment check on a fresh process, against the live Concordium testnet, in three
// modes. No payment is made: the gate's verify hook is called directly with a real signed authorization, so no money
// moves and no facilitator is involved. Everything else is the production path: the real gate, the real chain reader.
//
//   cold     nothing has been read yet (what a seller with no warm-up pays on its first request)
//   overlap  the registry reads were started a moment earlier and are still in flight when the request arrives (what the
//            seller did before warm-up existed: its recorder check ran in the background after it began to listen)
//   warm     the registry reads have finished (what the seller does now before it reports ready)
//
// Run once per trial, in a fresh process, so no state is shared between trials:
//   tsx scripts/warmup-latency.ts <cold|overlap|warm>
// Environment: AA_PAYER_KEY_FILE (a bound, active key), AA_RECORDER_KEY_FILE, AA_SELLER_PAY_TO.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import {
  GrpcWebChainReader,
  TESTNET_REGISTRY,
  warmRegistryReads,
  type ChainReader,
  type ContractId,
  type DecodeArgs,
  type EncodeArgs,
  type Hex,
  type InvokeArgs,
} from '@allegedly-autonomous/core';
import {
  AccountabilityGate,
  FileReceiptStore,
  loadRecorder,
  runInScope,
  type RequestScope,
} from '@allegedly-autonomous/gate';
import { readKeyFile } from '../src/key-file.js';

const mode = process.argv[2];
if (mode !== 'cold' && mode !== 'overlap' && mode !== 'warm')
  throw new Error('usage: warmup-latency.ts <cold|overlap|warm>');
const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};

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

/** Times every call the reader makes, so a slow trial can be attributed to a call (and a node spike told from the work done). */
function timed(
  inner: ChainReader,
  calls: { name: string; atMs: number; ms: number }[],
  origin: number,
): ChainReader {
  const wrap =
    <A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const started = performance.now();
      try {
        return await fn(...args);
      } finally {
        calls.push({ name, atMs: Math.round(started - origin), ms: Math.round(performance.now() - started) });
      }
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

const dir = mkdtempSync(join(tmpdir(), 'allegedly-warmup-'));
try {
  const calls: { name: string; atMs: number; ms: number }[] = [];
  const reader = timed(new GrpcWebChainReader(), calls, performance.now());
  const store = await FileReceiptStore.open({ dir });
  const gate = new AccountabilityGate({ reader, recorder: await loadRecorder(process.env), store });
  const payment = await signedPayment();

  let warmMs: number | null = null;
  let inFlight: Promise<unknown> | undefined;
  if (mode === 'warm') {
    try {
      warmMs = (await warmRegistryReads(reader, TESTNET_REGISTRY)).ms;
    } catch (error) {
      // the seller logs this and goes on; the trial is recorded as having had no warm-up and is left out of the figures
      console.log(
        JSON.stringify({
          mode,
          warmupFailed: true,
          reason: error instanceof Error ? error.message : 'error',
        }),
      );
      process.exit(0);
    }
  }
  if (mode === 'overlap') {
    inFlight = warmRegistryReads(reader, TESTNET_REGISTRY);
    await new Promise((resolve) => setTimeout(resolve, 5)); // the first request arrives a moment later
  }

  const verify = async () => {
    const scope: RequestScope = {};
    const started = performance.now();
    const outcome = await runInScope(scope, () =>
      gate.beforeVerify({ paymentPayload: payment, requirements }),
    );
    return {
      ms: Math.round(performance.now() - started),
      verdict: outcome === undefined ? 'accept' : outcome.reason,
    };
  };
  const before = calls.length;
  const first = await verify();
  const firstCalls = calls.slice(before).map((c) => `${c.name}:${c.ms}`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const second = await verify();
  await inFlight?.catch(() => undefined);
  console.log(
    JSON.stringify({
      mode,
      warmMs,
      firstVerifyMs: first.ms,
      secondVerifyMs: second.ms,
      verdict: first.verdict,
      firstVerifyCalls: firstCalls,
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
