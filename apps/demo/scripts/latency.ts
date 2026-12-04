// Latency measurements against the live Concordium testnet. No payment is made by any of them: each calls the resolver or the
// gate's verify hook directly with a real signed authorization that is never submitted, so no money moves and no facilitator is
// involved. Everything else is the production path: the real gate, the real chain reader, the real recorder.
//
//   tsx scripts/latency.ts revoke [runs]
//       Decomposes revoke-to-refusal latency, with a real revoke. For each run it records, on one wall clock:
//         T0  the revoke is handed to the node
//         T1  this client's wait for finalization returns (what the demo calls "finalized as seen by the client")
//         the revoke block's own timestamp, and its height H
//         P   the first time an independent poller sees a finalized block at height >= H
//         each payment attempt: when it started, when the gate answered, the finalized block it read, and the verdict
//         R   the first attempt that read a finalized block at height >= H (the first gate read that includes the revoke)
//       and prints the gaps between them. The run ends by registering a fresh agent, so the payer is accountable again.
//       Environment: AA_PAYER_KEY_FILE, AA_RECORDER_KEY_FILE, AA_CONCORDIUM_SEED_FILE, AA_OWNER_ACCOUNT, AA_OWNER_CRED,
//       AA_SELLER_PAY_TO. Optional: AA_LATENCY_RUNS (default 2), AA_LATENCY_OUT (a file to write the raw timeline to).
//
//   tsx scripts/latency.ts crosscheck [trials]
//       What the module check and the cross-check add to one resolution, under the production pacer (unchanged):
//         single      one TLS endpoint, no cross-check (the default configuration)
//         two         the TLS endpoint first and a plaintext second endpoint, cross-check off
//         crosscheck  the same two endpoints, cross-check on: the second node is asked for the pinned block
//       The three alternate in one process, after a warm-up of each, so the node's speed on the day affects all alike.
//       Environment: AA_PAYER_KEY_FILE (a key file), AA_SELLER_PAY_TO.
//
//   tsx scripts/latency.ts namespaces [trials]
//       What reading a second namespace adds to one resolution, under the production pacer (minimum gap between node calls,
//       unchanged):
//         v1  the single-namespace path (resolve, legacy eip155 only), which is what the gate did before namespaces
//         v2  the two-namespace path (resolveV2, eip155:84532 then eip155), at one pinned finalized block
//       The two paths alternate in one process, after the registry reads were warmed. Each trial is timed from the call to the
//       receipt body, and every reader call is counted. Environment: AA_PAYER_KEY_FILE (a key file), AA_SELLER_PAY_TO.
//
//   tsx scripts/latency.ts warmup <cold|overlap|warm>
//       The latency of the first payment check on a fresh process, in three modes:
//         cold     nothing has been read yet (what a seller with no warm-up pays on its first request)
//         overlap  the registry reads were started a moment earlier and are still in flight when the request arrives
//         warm     the registry reads have finished (what the seller does now before it reports ready)
//       Run once per trial, in a fresh process, so no state is shared between trials.
//       Environment: AA_PAYER_KEY_FILE (a bound, active key), AA_RECORDER_KEY_FILE, AA_SELLER_PAY_TO.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import {
  FailoverChainReader,
  GrpcWebChainReader,
  NETWORK_CONFIGS,
  TESTNET_REGISTRY,
  resolve,
  resolveV2,
  warmRegistryReads,
  type ChainReader,
  type ContractId,
  type DecodeArgs,
  type EncodeArgs,
  type EndpointConfig,
  type Hex,
  type InvokeArgs,
  type ReceiptBodyV2,
} from '@allegedly-autonomous/core';
import {
  AccountabilityGate,
  FileReceiptStore,
  loadRecorder,
  runInScope,
  type RequestScope,
} from '@allegedly-autonomous/gate';
import { createOps } from '../src/ops.js';
import { readKeyFile } from '../src/key-file.js';

// ---- shared pieces

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const sleep = (ms: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const paymentRequirements = () => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: USDC,
  amount: '1000',
  payTo: env('AA_SELLER_PAY_TO'),
  maxTimeoutSeconds: 600,
  extra: { name: 'USDC', version: '2' },
});
type Requirements = ReturnType<typeof paymentRequirements>;
type PayerAccount = ReturnType<typeof privateKeyToAccount>;

const payerAccount = async (): Promise<PayerAccount> =>
  privateKeyToAccount(await readKeyFile(env('AA_PAYER_KEY_FILE'), 'payer'));

/** A real signed EIP-3009 authorization. It is only ever shown to the gate or the resolver, never to a facilitator. */
async function signedPayment(account: PayerAccount, requirements: Requirements, validSeconds: number) {
  const nonce = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}` as Hex;
  const authorization = {
    from: account.address,
    to: requirements.payTo,
    value: requirements.amount,
    validAfter: '0',
    validBefore: String(Math.floor(Date.now() / 1000) + validSeconds),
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

/** A reader that runs every call of `inner` through `around` (to count it, or to time it). */
function wrapReader(
  inner: ChainReader,
  around: <R>(name: string, call: () => Promise<R>) => Promise<R>,
): ChainReader {
  return {
    genesisHash: () => around('genesisHash', () => inner.genesisHash()),
    finalizedBlock: () => around('finalizedBlock', () => inner.finalizedBlock()),
    blockInfo: (h: string) => around('blockInfo', () => inner.blockInfo(h)),
    moduleRefAt: (c: ContractId, b: string) => around('moduleRefAt', () => inner.moduleRefAt(c, b)),
    encodeParameter: (a: EncodeArgs) => around('encodeParameter', () => inner.encodeParameter(a)),
    invoke: (a: InvokeArgs) => around('invoke', () => inner.invoke(a)),
    decodeReturn: (a: DecodeArgs) => around('decodeReturn', () => inner.decodeReturn(a)),
  };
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

// ---- revoke: revoke-to-refusal latency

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

async function oneRevokeRun(index: number, account: PayerAccount, requirements: Requirements) {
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
    const payment = await signedPayment(account, requirements, 600);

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

    return {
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
        'revoke submitted -> first refusal (end to end)': firstAware ? firstAware.answeredAt - T0 : null,
        'client sees finalized -> first refusal': firstAware ? firstAware.answeredAt - T1 : null,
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

async function revokeLatency(runsArg: string | undefined): Promise<void> {
  const requirements = paymentRequirements();
  const account = await payerAccount();
  const runs = Number(runsArg ?? process.env['AA_LATENCY_RUNS'] ?? '2');
  const results = [];
  for (let i = 1; i <= runs; i++) {
    results.push(await oneRevokeRun(i, account, requirements));
    await sleep(2000);
  }
  const out = process.env['AA_LATENCY_OUT'];
  if (out) writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
  for (const r of results) {
    const { attempts, ...rest } = r;
    console.log(JSON.stringify(rest, null, 2));
    console.log(`attempts: ${attempts.length}`);
  }
}

// ---- crosscheck: what the module check and the cross-check add

async function crosscheckLatency(trialsArg: string | undefined): Promise<void> {
  const trials = Number(trialsArg ?? '10');
  // the testnet genesis from configuration, as every reader gets it
  const expectedGenesis = NETWORK_CONFIGS.testnet.genesisHash;
  const requirements = paymentRequirements();
  const paymentPayload = await signedPayment(await payerAccount(), requirements, 900);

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
}

// ---- namespaces: what reading a second namespace adds

async function namespaceLatency(trialsArg: string | undefined): Promise<void> {
  const trials = Number(trialsArg ?? '10');
  const requirements = paymentRequirements();
  const inner = new GrpcWebChainReader();
  await warmRegistryReads(inner, TESTNET_REGISTRY);
  const payment = await signedPayment(await payerAccount(), requirements, 600);

  const results: { v1: number[]; v2: number[] } = { v1: [], v2: [] };
  const calls: { v1: Record<string, number>; v2: Record<string, number> } = { v1: {}, v2: {} };
  for (let i = 0; i < trials; i++) {
    // alternate which path goes first, so neither always benefits from the other's warmed state
    const order = i % 2 === 0 ? (['v1', 'v2'] as const) : (['v2', 'v1'] as const);
    for (const path of order) {
      const counts: Record<string, number> = {};
      const reader = wrapReader(inner, <R>(name: string, call: () => Promise<R>): Promise<R> => {
        counts[name] = (counts[name] ?? 0) + 1;
        return call();
      });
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
  console.log(
    JSON.stringify({
      summary: { v1: summary(results.v1), v2: summary(results.v2) },
      addedMedianMs: median(results.v2) - median(results.v1),
      callsPerResolution: calls,
      pacerMinGapMs: 100,
    }),
  );
}

// ---- warmup: the first payment check on a fresh process

async function warmupLatency(mode: 'cold' | 'overlap' | 'warm'): Promise<void> {
  const requirements = paymentRequirements();
  const account = await payerAccount();
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-warmup-'));
  try {
    const calls: { name: string; atMs: number; ms: number }[] = [];
    const origin = performance.now();
    // times every call the reader makes, so a slow trial can be attributed to a call (and a node spike told from the work done)
    const reader = wrapReader(new GrpcWebChainReader(), async <R>(name: string, call: () => Promise<R>) => {
      const started = performance.now();
      try {
        return await call();
      } finally {
        calls.push({ name, atMs: Math.round(started - origin), ms: Math.round(performance.now() - started) });
      }
    });
    const store = await FileReceiptStore.open({ dir });
    const gate = new AccountabilityGate({ reader, recorder: await loadRecorder(process.env), store });
    const payment = await signedPayment(account, requirements, 600);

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
        return;
      }
    }
    if (mode === 'overlap') {
      inFlight = warmRegistryReads(reader, TESTNET_REGISTRY);
      await sleep(5); // the first request arrives a moment later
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
    await sleep(300);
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
}

// ---- dispatch

const USAGE =
  'usage: latency.ts revoke [runs] | crosscheck [trials] | namespaces [trials] | warmup <cold|overlap|warm>';
const [command, argument] = process.argv.slice(2);
switch (command) {
  case 'revoke':
    await revokeLatency(argument);
    break;
  case 'crosscheck':
    await crosscheckLatency(argument);
    process.exit(0);
    break;
  case 'namespaces':
    await namespaceLatency(argument);
    break;
  case 'warmup':
    if (argument !== 'cold' && argument !== 'overlap' && argument !== 'warm') throw new Error(USAGE);
    await warmupLatency(argument);
    break;
  default:
    throw new Error(USAGE);
}
