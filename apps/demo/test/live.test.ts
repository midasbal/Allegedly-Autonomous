// LIVE, opt-in: set AA_LIVE_TESTS=1. These tests spend real testnet money (0.001 USDC per payment, two payments), send
// real Concordium testnet transactions, and settle on Base Sepolia through a facilitator. Run them with `pnpm test:live`.
// They leave the payer key accountable, with a fresh active agent, when they finish.
//
// By default the facilitator is this repository's own (apps/demo/src/facilitator.ts, running in the test process with
// the key from AA_FACILITATOR_KEY_FILE). Its account pays the gas, so it must hold Base Sepolia ETH. Before anything
// else the test checks that balance, and if it is zero it checks again every 30 seconds for up to 15 minutes, then stops
// with a message. Set AA_LIVE_FACILITATOR=public to use the public x402.org facilitator instead.
//
// Required environment (paths and addresses, never keys):
//   AA_PAYER_KEY_FILE, AA_RECORDER_KEY_FILE, AA_CONCORDIUM_SEED_FILE, AA_OWNER_ACCOUNT, AA_OWNER_CRED, AA_SELLER_PAY_TO,
//   and AA_FACILITATOR_KEY_FILE unless AA_LIVE_FACILITATOR=public
// Optional: AA_EVM_RPC_URL (default https://sepolia.base.org)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { createPublicClient, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GrpcWebChainReader,
  createSettlementChecker,
  replay,
  verifyRecorderSignature,
  type Receipt,
} from '@allegedly-autonomous/core';
import {
  AccountabilityGate,
  FilePinBook,
  FileReceiptStore,
  loadRecorder,
  type GateEvent,
} from '@allegedly-autonomous/gate';
import { runAgent } from '../src/agent.js';
import { NETWORK } from '../src/config.js';
import { buildFacilitator, createFacilitatorApp, evmExactRegistration } from '../src/facilitator.js';
import { readKeyFile } from '../src/key-file.js';
import { silentLogger } from '../src/log.js';
import { createOps } from '../src/ops.js';
import { createSeller } from '../src/seller.js';

const live = process.env['AA_LIVE_TESTS'] === '1';
const publicFacilitator = process.env['AA_LIVE_FACILITATOR'] === 'public';
const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name} to run the live tests`);
  return value;
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A facilitator that cannot pay gas cannot settle. Waits for ETH, as the live-test rules say, then gives up. */
async function waitForGas(rpcUrl: string, address: `0x${string}`): Promise<bigint> {
  const client = createPublicClient({ chain: baseSepolia, transport: http(rpcUrl) });
  const deadline = Date.now() + 15 * 60_000;
  for (;;) {
    const balance = await client.getBalance({ address });
    console.log(`facilitator ${address} holds ${formatEther(balance)} ETH on Base Sepolia`);
    if (balance > 0n) return balance;
    if (Date.now() >= deadline) {
      throw new Error(
        `the facilitator account ${address} still holds no Base Sepolia ETH after 15 minutes, so nothing can settle`,
      );
    }
    await pause(30_000);
  }
}

describe.skipIf(!live)(
  'live: the seller, the gate, a facilitator, Base Sepolia and the Concordium testnet',
  () => {
    let base = '';
    let dir = '';
    let close: () => Promise<void> = async () => undefined;
    const events: GateEvent[] = [];
    const reader = new GrpcWebChainReader();
    const rpc = process.env['AA_EVM_RPC_URL'] ?? 'https://sepolia.base.org';
    let ops: ReturnType<typeof createOps>;
    const timings: Record<string, number | string> = {};
    const transactions: string[] = [];
    let acceptedEarlier = false;

    beforeAll(async () => {
      let facilitatorUrl = 'https://x402.org/facilitator';
      const closers: Array<() => Promise<void>> = [];
      if (!publicFacilitator) {
        const account = privateKeyToAccount(await readKeyFile(env('AA_FACILITATOR_KEY_FILE'), 'facilitator'));
        timings['facilitator'] = account.address;
        await waitForGas(rpc, account.address);
        const app = createFacilitatorApp({
          facilitator: buildFacilitator([evmExactRegistration({ account, rpcUrl: rpc })]),
          log: silentLogger,
          networks: [NETWORK],
          payToAllow: [env('AA_SELLER_PAY_TO')],
        });
        const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
        await new Promise<void>((resolve) => server.once('listening', () => resolve()));
        facilitatorUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
      }

      dir = mkdtempSync(join(tmpdir(), 'allegedly-live-'));
      const recorder = await loadRecorder(process.env);
      const store = await FileReceiptStore.open({ dir: join(dir, 'receipts') });
      const book = await FilePinBook.open(join(dir, 'pins.json'));
      const gate = new AccountabilityGate({
        reader,
        recorder,
        store,
        tofu: { book, pin: 'owner' },
        log: (event) => void events.push({ ...event, at: Date.now() } as GateEvent),
      });
      const app = createSeller({
        gate,
        store,
        payTo: env('AA_SELLER_PAY_TO'),
        facilitatorUrl,
        corsOrigins: [],
        trustProxyHops: 0,
        log: silentLogger,
      });
      const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
      await new Promise<void>((resolve) => server.once('listening', () => resolve()));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      closers.push(
        () => new Promise<void>((resolve) => server.close(() => resolve())),
        () => store.close(),
      );
      close = async () => {
        for (const c of closers) await c();
      };
      ops = createOps({
        keyFile: env('AA_PAYER_KEY_FILE'),
        seedFile: env('AA_CONCORDIUM_SEED_FILE'),
        ownerAccount: env('AA_OWNER_ACCOUNT'),
        ownerCred: Number(env('AA_OWNER_CRED')),
        reader,
      });
    }, 17 * 60_000);

    afterAll(async () => {
      await close();
      if (dir) rmSync(dir, { recursive: true, force: true });
      console.log('LIVE TIMINGS', JSON.stringify(timings));
      console.log('LIVE SETTLEMENT TRANSACTIONS', JSON.stringify(transactions));
      console.log('LIVE GATE EVENTS', JSON.stringify(events.map((e) => ({ ...e, payer: undefined }))));
    });

    // With AA_LIVE_SAVE_DIR set, the receipts this run makes are kept, to be recorded as fixtures afterwards.
    const saveDir = process.env['AA_LIVE_SAVE_DIR'];
    const save = (name: string, receipt: Receipt): void => {
      if (!saveDir) return;
      mkdirSync(saveDir, { recursive: true });
      writeFileSync(join(saveDir, name), JSON.stringify(receipt, null, 2) + '\n');
    };
    const fetchReceipt = async (id: string): Promise<Receipt> =>
      (await (await fetch(`${base}/receipts/${id}`)).json()) as Receipt;
    const pay = () =>
      runAgent({ url: `${base}/api/ping`, keyFile: env('AA_PAYER_KEY_FILE'), maxAmount: 2000n });

    it('a. pays once: accepted, settled, a signed receipt with the settlement, which replays with the settlement check passing', async () => {
      expect((await ops.status()).agent?.status).toBe('Active');
      const outcome = await pay();
      expect(outcome).toMatchObject({ ok: true, status: 200 });
      acceptedEarlier = true;
      expect(outcome.settlement?.transaction).toMatch(/^0x[0-9a-f]{64}$/i);
      transactions.push(outcome.settlement!.transaction);
      expect(outcome.receiptId).toMatch(/^[0-9a-f]{64}$/);

      const receipt = await fetchReceipt(outcome.receiptId!);
      expect(receipt.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
      expect(receipt.body.settle?.mode).toMatch(/^(reused|reread)$/);
      expect(receipt.settlement).toEqual({
        network: 'eip155:84532',
        transactionHash: outcome.settlement!.transaction,
      });
      expect(await verifyRecorderSignature(receipt)).toMatchObject({ present: true, ok: true });

      const report = await replay(receipt, { reader, settlementChecker: createSettlementChecker(rpc) });
      console.log(
        JSON.stringify({
          receiptId: receipt.id,
          settlement: receipt.settlement,
          checks: report.checks.map((c) => `${c.result} ${c.name}`),
        }),
      );
      expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
      expect(report.checks.find((c) => c.name === 'settlement')?.result).toBe('pass');
      expect(report.checks.find((c) => c.name === 'recorder.accountable')?.result).toBe('pass');
      timings['verifyMs'] = events.find((e) => e.event === 'verify')!.ms!;
      timings['settleMs'] = events.find((e) => e.event === 'settle')!.ms!;
      timings['receiptA'] = receipt.id;
      save('settle-a.json', receipt);
      save('verify-a.json', await fetchReceipt(receipt.body.settle!.verifyReceiptId));
    }, 240_000);

    it('b. after the payer agent is revoked, a payment is refused with key_bound_no_active_agent and a receipt that replays', async () => {
      await pause(2000);
      const revoked = await ops.revoke('live test: revoke');
      const revokeBlock = await reader.blockInfo(revoked.block);
      const attemptStartedAt = Date.now();
      const outcome = await pay();
      const attemptAnsweredAt = Date.now();
      expect(outcome.ok).toBe(false);
      expect(outcome.status).toBe(402);
      expect(outcome.receiptId).toMatch(/^[0-9a-f]{64}$/);
      expect(outcome.settlement).toBeNull();

      const receipt = await fetchReceipt(outcome.receiptId!);
      expect(receipt.body.verdict).toEqual({ decision: 'refuse', reason: 'key_bound_no_active_agent' });
      // The refusal's receipt pins a finalized block at or after the block that holds the revoke
      expect(Number(receipt.body.chain!.block.height)).toBeGreaterThanOrEqual(Number(revokeBlock.height));
      const verify = events.filter((e) => e.event === 'verify' && e.decision === 'refuse').at(-1)!;
      Object.assign(timings, {
        revokeSubmittedToClientFinalizedMs: revoked.finalizedSeenAtMs - revoked.submittedAtMs,
        revokeClientFinalizedToAttemptStartMs: attemptStartedAt - revoked.finalizedSeenAtMs,
        revokeClientFinalizedToRefusalMs: attemptAnsweredAt - revoked.finalizedSeenAtMs,
        revokeSubmittedToRefusalMs: attemptAnsweredAt - revoked.submittedAtMs,
        refusalGateVerifyMs: verify.ms!,
        revokeBlockHeight: revokeBlock.height,
        refusalReadHeight: receipt.body.chain!.block.height,
      });
      // The context says what became of the agent the payer had before. The gate only knows that agent if it saw this
      // payer accepted earlier in the run (scenario a), so the context is asserted only then.
      if (acceptedEarlier) {
        expect(receipt.body.context).toEqual({ token: revoked.revokedToken, classification: 'revoked' });
      }
      const report = await replay(receipt, { reader });
      console.log(
        JSON.stringify({
          receiptId: receipt.id,
          verdict: receipt.body.verdict,
          context: receipt.body.context,
          checks: report.checks.map((c) => `${c.result} ${c.name}`),
        }),
      );
      expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
      expect(report.ok).toBe(true);
      timings['receiptB'] = receipt.id;
      save('refusal-b.json', receipt);
    }, 120_000);

    it('c. re-links the payer key to a fresh agent, and the next payment is accepted and settled again', async () => {
      await pause(2000);
      const before = (await ops.status()).agent;
      expect(before?.status).not.toBe('Active');
      await ops.register();
      await pause(1500);
      const after = (await ops.status()).agent;
      expect(after?.status).toBe('Active');
      expect(after?.tokenId).not.toBe(before?.tokenId);
      const outcome = await pay();
      expect(outcome).toMatchObject({ ok: true, status: 200 });
      expect(outcome.settlement?.transaction).toMatch(/^0x[0-9a-f]{64}$/i);
      transactions.push(outcome.settlement!.transaction);
      timings['receiptC'] = outcome.receiptId!;
      const settledC = await fetchReceipt(outcome.receiptId!);
      save('settle-c.json', settledC);
      save('verify-c.json', await fetchReceipt(settledC.body.settle!.verifyReceiptId));
      timings['agentAfterRelink'] = after!.tokenId;
    }, 240_000);
  },
);
