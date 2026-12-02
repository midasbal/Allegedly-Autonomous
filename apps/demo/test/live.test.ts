// LIVE, opt-in: set AA_LIVE_TESTS=1. These tests spend real testnet money (0.001 USDC per payment, two payments), send
// real Concordium testnet transactions, and call the public x402.org facilitator and the public testnet nodes.
// Run them with `pnpm test:live`. They leave the payer key accountable, with a fresh active agent, when they finish.
//
// Required environment (paths and addresses, never keys):
//   AA_PAYER_KEY_FILE, AA_RECORDER_KEY_FILE, AA_CONCORDIUM_SEED_FILE, AA_OWNER_ACCOUNT, AA_OWNER_CRED, AA_SELLER_PAY_TO
// Optional: AA_EVM_RPC_URL (default https://sepolia.base.org)
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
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
import { silentLogger } from '../src/log.js';
import { createOps } from '../src/ops.js';
import { createSeller } from '../src/seller.js';

const live = process.env['AA_LIVE_TESTS'] === '1';
const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name} to run the live tests`);
  return value;
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!live)('live: the seller, the gate, Base Sepolia and the Concordium testnet', () => {
  let base = '';
  let dir = '';
  let close: () => Promise<void> = async () => undefined;
  const events: GateEvent[] = [];
  const reader = new GrpcWebChainReader();
  const rpc = process.env['AA_EVM_RPC_URL'] ?? 'https://sepolia.base.org';
  let ops: ReturnType<typeof createOps>;
  let acceptedEarlier = false;
  const timings: Record<string, number> = {};

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'allegedly-live-'));
    const recorder = await loadRecorder(process.env);
    const store = await FileReceiptStore.open({ dir: join(dir, 'receipts') });
    const book = await FilePinBook.open(join(dir, 'pins.json'));
    const gate = new AccountabilityGate({
      reader,
      recorder,
      store,
      tofu: { book, pin: 'owner' },
      log: (event) => void events.push(event),
    });
    const app = createSeller({
      gate,
      store,
      payTo: env('AA_SELLER_PAY_TO'),
      facilitatorUrl: 'https://x402.org/facilitator',
      corsOrigins: [],
      trustProxyHops: 0,
      log: silentLogger,
    });
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await store.close();
    };
    ops = createOps({
      keyFile: env('AA_PAYER_KEY_FILE'),
      seedFile: env('AA_CONCORDIUM_SEED_FILE'),
      ownerAccount: env('AA_OWNER_ACCOUNT'),
      ownerCred: Number(env('AA_OWNER_CRED')),
      reader,
    });
  });

  afterAll(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
    console.log(
      'LIVE TIMINGS',
      JSON.stringify(timings),
      'GATE EVENTS',
      JSON.stringify(events.map((e) => ({ ...e, payer: undefined }))),
    );
  });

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
  });

  it('b. after the payer agent is revoked, a payment is refused with key_bound_no_active_agent and a receipt that replays', async () => {
    await pause(2000);
    const revokedAt = Date.now();
    const revoked = await ops.revoke('live test: revoke');
    timings['revokeSubmitToFinalizedMs'] = revoked.submitToFinalizedMs;
    const outcome = await pay();
    timings['revokeToRefusalMs'] = Date.now() - revokedAt;
    expect(outcome.ok).toBe(false);
    expect(outcome.status).toBe(402);
    expect(outcome.receiptId).toMatch(/^[0-9a-f]{64}$/);
    expect(outcome.settlement).toBeNull();

    const receipt = await fetchReceipt(outcome.receiptId!);
    expect(receipt.body.verdict).toEqual({ decision: 'refuse', reason: 'key_bound_no_active_agent' });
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
  });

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
  });
});
