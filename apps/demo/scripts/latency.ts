// Decomposes revoke-to-refusal latency against the live Concordium testnet. No payment is made: the attempts call the
// gate's verify hook directly, with a real signed authorization, so no money moves and no facilitator is involved.
// Everything else is the production path: the real gate, the real chain reader, the real recorder, a real revoke.
//
// For each run it records, on one wall clock:
//   T0  the revoke is handed to the node
//   T1  this client's wait for finalization returns (what the demo calls "finalized as seen by the client")
//   the revoke block's own timestamp, and its height H
//   P   the first time an independent poller sees a finalized block at height >= H
//   each payment attempt: when it started, when the gate answered, the finalized block it read, and the verdict
//   R   the first attempt that read a finalized block at height >= H (the first gate read that includes the revoke)
// and prints the gaps between them. The run ends by registering a fresh agent, so the payer is accountable again.
//
// Environment: AA_PAYER_KEY_FILE, AA_RECORDER_KEY_FILE, AA_CONCORDIUM_SEED_FILE, AA_OWNER_ACCOUNT, AA_OWNER_CRED,
// AA_SELLER_PAY_TO. Optional: AA_LATENCY_RUNS (default 2), AA_LATENCY_OUT (a file to write the raw timeline to).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { GrpcWebChainReader, type Hex } from '@allegedly-autonomous/core';
import {
  AccountabilityGate,
  FileReceiptStore,
  loadRecorder,
  runInScope,
  type RequestScope,
} from '@allegedly-autonomous/gate';
import { createOps } from '../src/ops.js';
import { readKeyFile } from '../src/key-file.js';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** A real signed EIP-3009 authorization. It is only ever shown to the gate, never to a facilitator. */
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

interface Attempt {
  startedAt: number;
  answeredAt: number;
  ms: number;
  verdict: string;
  blockHeight: number | null;
  blockHash: string | null;
}
interface Poll {
  at: number;
  height: number;
}

async function oneRun(index: number) {
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-latency-'));
  const gateReader = new GrpcWebChainReader();
  const pollReader = new GrpcWebChainReader();
  const infoReader = new GrpcWebChainReader();
  const store = await FileReceiptStore.open({ dir });
  // The measurement must not be throttled by the gate's own abuse control, or it would measure the throttle.
  const gate = new AccountabilityGate({
    reader: gateReader,
    recorder: await loadRecorder(process.env),
    store,
    limits: { payer: { capacity: 10_000, refillPerSecond: 10_000, maxKeys: 10 } },
  });
  const ops = createOps({
    keyFile: env('AA_PAYER_KEY_FILE'),
    seedFile: env('AA_CONCORDIUM_SEED_FILE'),
    ownerAccount: env('AA_OWNER_ACCOUNT'),
    ownerCred: Number(process.env['AA_OWNER_CRED'] ?? '0'),
    reader: infoReader,
  });
  try {
    if ((await ops.status()).agent?.status !== 'Active') await ops.register();
    await sleep(1500);
    const payment = await signedPayment();

    const attempts: Attempt[] = [];
    const polls: Poll[] = [];
    let running = true;

    const attemptLoop = (async () => {
      while (running) {
        const scope: RequestScope = {};
        const startedAt = Date.now();
        const outcome = await runInScope(scope, () =>
          gate.beforeVerify({ paymentPayload: payment, requirements }),
        );
        const answeredAt = Date.now();
        const stored = scope.receiptId === undefined ? undefined : await store.get(scope.receiptId);
        const chain = stored?.receipt.body.chain ?? null;
        attempts.push({
          startedAt,
          answeredAt,
          ms: answeredAt - startedAt,
          verdict: outcome === undefined ? 'accept' : outcome.reason,
          blockHeight: chain === null ? null : Number(chain.block.height),
          blockHash: chain?.block.hash ?? null,
        });
        await sleep(300);
      }
    })();
    const pollLoop = (async () => {
      while (running) {
        try {
          const block = await pollReader.finalizedBlock();
          polls.push({ at: Date.now(), height: Number(block.height) });
        } catch {
          // a failed poll is simply a missing sample
        }
        await sleep(350);
      }
    })();

    await sleep(3000); // a baseline of accepted attempts before the revoke
    const revoke = await ops.revoke('latency run');
    const revokeBlock = await infoReader.blockInfo(revoke.block);
    const height = Number(revokeBlock.height);
    const slotTime = Date.parse(revokeBlock.slotTime);

    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const refused = attempts.filter(
        (a) => a.startedAt > revoke.submittedAtMs && a.blockHeight !== null && a.blockHeight >= height,
      );
      if (refused.length >= 3) break;
      await sleep(200);
    }
    running = false;
    await Promise.all([attemptLoop, pollLoop]);

    const firstAware = attempts.find((a) => a.blockHeight !== null && a.blockHeight >= height);
    const lastBefore = [...attempts]
      .reverse()
      .find(
        (a) =>
          a.blockHeight !== null &&
          a.blockHeight < height &&
          a.answeredAt <= (firstAware?.answeredAt ?? Infinity),
      );
    const firstPoll = polls.find((p) => p.height >= height);
    const lastPollBefore = [...polls].reverse().find((p) => p.height < height);
    const T0 = revoke.submittedAtMs;
    const T1 = revoke.finalizedSeenAtMs;
    const rel = (t: number | undefined) => (t === undefined ? null : t - T0);

    const result = {
      run: index,
      revokeBlockHeight: height,
      T0_submitted: 0,
      blockTimestamp_rel: slotTime - T0,
      T1_clientSawFinalized_rel: T1 - T0,
      poller: {
        lastSampleBelowH_rel: rel(lastPollBefore?.at),
        firstSampleAtOrAboveH_rel: rel(firstPoll?.at),
        sampleSpacingMs: 350,
      },
      gate: {
        lastAcceptedAnswered_rel: rel(lastBefore?.answeredAt),
        lastAcceptedReadHeight: lastBefore?.blockHeight ?? null,
        firstReadIncludingRevoke_started_rel: rel(firstAware?.startedAt),
        firstReadIncludingRevoke_answered_rel: rel(firstAware?.answeredAt),
        firstRefusalGateMs: firstAware?.ms ?? null,
        firstRefusalVerdict: firstAware?.verdict ?? null,
        firstRefusalReadHeight: firstAware?.blockHeight ?? null,
      },
      gaps_ms: {
        'revoke submitted -> client sees it finalized': T1 - T0,
        'block timestamp -> client sees it finalized': T1 - slotTime,
        'revoke submitted -> first refusal (the M2 figure)': firstAware ? firstAware.answeredAt - T0 : null,
        'client sees finalized -> first refusal (the M0b figure)': firstAware
          ? firstAware.answeredAt - T1
          : null,
        'poller first sees finalized >= H -> first refusal':
          firstAware && firstPoll ? firstAware.answeredAt - firstPoll.at : null,
        'gate answer duration, the refusal itself': firstAware?.ms ?? null,
      },
      attempts: attempts.map((a) => ({
        start_rel: a.startedAt - T0,
        ms: a.ms,
        verdict: a.verdict,
        height: a.blockHeight,
      })),
    };
    return result;
  } finally {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
    // leave the payer accountable, whatever happened
    try {
      if ((await ops.status()).agent?.status !== 'Active') await ops.register();
    } catch {
      console.error('could not restore the payer agent: run `ops register`');
    }
  }
}

const runs = Number(process.env['AA_LATENCY_RUNS'] ?? '2');
const results = [];
for (let i = 1; i <= runs; i++) {
  results.push(await oneRun(i));
  await sleep(2000);
}
const out = process.env['AA_LATENCY_OUT'];
if (out) writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
for (const r of results) {
  const { attempts, ...summary } = r;
  console.log(JSON.stringify(summary, null, 2));
  console.log(`attempts: ${attempts.length}`);
}
