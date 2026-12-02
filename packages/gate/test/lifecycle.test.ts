import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { replay, type BlockInfo, type Receipt } from '@allegedly-autonomous/core';
import { FIXTURES_DIR, type RecordedCase } from '../../core/test/support/fixtures.js';
import type { RecordedCall } from '../../core/test/support/recorded-reader.js';
import { runInScope, type RequestScope } from '../src/index.js';
import { ScriptedReader, harness, hookContext, type Harness } from './support.js';

// RECORDED from the live Concordium testnet and Base Sepolia, for one payer key (0x999c...). The same signed payment
// was resolved at an accountable block, then the payer's agent was revoked on chain and the payer paid again. So this
// is a real "accountable, then revoked" pair for one key, which is what the settle recheck exists to catch.
const dir = resolvePath(FIXTURES_DIR, 'gate');
const read = <T>(name: string): T => JSON.parse(readFileSync(resolvePath(dir, name), 'utf8')) as T;
const accepted = read<Receipt>('settle-receipt.json');
const refused = read<Receipt>('refusal-receipt.json');
const callsBefore = read<{ calls: RecordedCall[] }>('settle-replay-calls.json').calls;
const callsAfter = read<{ calls: RecordedCall[] }>('refusal-replay-calls.json').calls;

const blockOf = (r: Receipt): BlockInfo => ({
  hash: r.body.chain!.block.hash,
  height: r.body.chain!.block.height,
  slotTime: r.body.chain!.block.slotTime,
  finalized: true,
});
const before = blockOf(accepted);
const after = blockOf(refused);

// the payment the first receipt recorded, rebuilt as the payload the seller received
const payment = accepted.body.payment;
const paymentPayload = {
  x402Version: 2,
  accepted: payment.requirements,
  payload: { authorization: payment.authorization, signature: payment.signature },
};
const requirements = {
  scheme: payment.requirements.scheme,
  network: payment.requirements.network,
  asset: payment.requirements.asset,
  amount: payment.requirements.amount,
  payTo: payment.requirements.payTo,
  extra: {
    assetTransferMethod: payment.requirements.assetTransferMethod,
    name: payment.requirements.domain!.name,
    version: payment.requirements.domain!.version,
  },
};
const asCase = {
  nowUnix: Number(accepted.body.observedAtUnix),
  calls: [],
  paymentPayload,
  requirements,
} as unknown as RecordedCase;

const open: Harness[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.cleanup();
});

describe('the settle recheck over a real accountable-then-revoked pair', () => {
  it('refuses to settle a payment whose payer was revoked between verify and settle, and says so in a receipt that replays', async () => {
    const reader = new ScriptedReader([...callsBefore, ...callsAfter], [before, after]);
    const h = await harness(asCase, { reader });
    open.push(h);

    expect(await h.gate.beforeVerify(hookContext(asCase))).toBeUndefined();
    const scope: RequestScope = {};
    const outcome = await runInScope(scope, () => h.gate.beforeSettle(hookContext(asCase)));
    expect(outcome).toMatchObject({ abort: true, reason: 'aa_not_accountable:key_bound_no_active_agent' });

    const [verifyReceipt, settleReceipt] = (await h.store.list({ limit: 2 })).map((s) => s.receipt).reverse();
    expect(verifyReceipt!.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(verifyReceipt!.body.chain?.block.hash).toBe(before.hash);
    expect(settleReceipt!.body.settle).toEqual({ mode: 'reread', verifyReceiptId: verifyReceipt!.id });
    expect(settleReceipt!.body.verdict).toEqual({ decision: 'refuse', reason: 'key_bound_no_active_agent' });
    expect(settleReceipt!.body.chain?.block.hash).toBe(after.hash);
    expect(scope.receiptId).toBe(settleReceipt!.id);

    // the settle receipt is a complete, independent record of the later block
    const report = await replay(settleReceipt!, {
      reader: new ScriptedReader([...callsBefore, ...callsAfter], [before, after]),
      recorderAccountability: false,
    });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    expect(report.ok).toBe(true);

    // nothing was settled, and the payment is forgotten: a second settle attempt has no record
    expect(await h.gate.beforeSettle(hookContext(asCase))).toMatchObject({
      reason: 'aa_unavailable:no_verify_record',
    });
    expect(h.events.map((e) => e.event)).toEqual(['verify', 'settle', 'unavailable']);
    expect(h.events.find((e) => e.event === 'settle')).toMatchObject({ decision: 'refuse', mode: 'reread' });
  });

  it('reuses the verify result when the finalized block has not moved, on the same real payment', async () => {
    // the finalized block is the accountable one at both steps (the block moving with an unchanged answer is
    // covered in gate.test.ts, over a real pair of blocks for another key)
    const reader = new ScriptedReader([...callsBefore, ...callsAfter], [before, before]);
    const h = await harness(asCase, { reader });
    open.push(h);
    expect(await h.gate.beforeVerify(hookContext(asCase))).toBeUndefined();
    expect(await h.gate.beforeSettle(hookContext(asCase))).toBeUndefined();
    expect((await h.store.list({ limit: 1 }))[0]!.receipt.body.settle?.mode).toBe('reused');
  });
});
