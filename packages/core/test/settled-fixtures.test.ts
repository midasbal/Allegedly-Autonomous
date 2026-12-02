import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { receiptId, verifyRecorderSignature } from '../src/receipt.js';
import { replay } from '../src/replay.js';
import {
  confirmAuthorizationUsed,
  type EvmTxReceiptLike,
  type SettlementChecker,
} from '../src/settlement.js';
import type { Receipt } from '../src/types.js';
import { FIXTURES_DIR } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';
import { schemaErrors } from './support/schema.js';

// RECORDED from a live run of the demo on 2026-12-02: a real x402 payment on Base Sepolia, checked by the gate, settled
// through the self-hosted facilitator (the official @x402/evm exact scheme), then replayed against the live Concordium
// testnet and Base Sepolia. The Concordium reads and the settlement transaction receipts were recorded at that replay.
const dir = resolve(FIXTURES_DIR, 'settled');
const read = <T>(name: string): T => JSON.parse(readFileSync(resolve(dir, name), 'utf8')) as T;
const text = (name: string): string => readFileSync(resolve(dir, name), 'utf8');

interface TxRecord extends EvmTxReceiptLike {
  transactionHash: string;
  network: string;
}
const calls = (stem: string): RecordedCall[] =>
  read<{ calls: RecordedCall[] }>(`${stem}.replay-calls.json`).calls;
/** Answers the settlement check from the recorded transaction receipt, exactly as the live check answers from the RPC. */
const recordedChecker =
  (tx: TxRecord): SettlementChecker =>
  async (settlement, auth) =>
    settlement.transactionHash.toLowerCase() === tx.transactionHash.toLowerCase()
      ? confirmAuthorizationUsed(tx, auth)
      : { ok: false, detail: 'no recorded transaction for this hash' };

describe.each([['a'], ['c']])('the settled payment in scenario %s', (letter) => {
  const settle = read<Receipt>(`settle-${letter}.json`);
  const verify = read<Receipt>(`verify-${letter}.json`);
  const tx = read<TxRecord>(`settle-${letter}.tx.json`);

  it('has two receipts that are valid under the schema, with matching ids, signed by the registered recorder', async () => {
    for (const r of [settle, verify]) {
      expect(schemaErrors(r)).toEqual([]);
      expect(receiptId(r.body)).toBe(r.id);
      expect(await verifyRecorderSignature(r)).toMatchObject({ present: true, ok: true });
      expect(r.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    }
    expect(verify.body.settle).toBeUndefined();
    expect(verify.settlement).toBeUndefined();
    expect(settle.body.settle?.verifyReceiptId).toBe(verify.id);
    expect(settle.body.payment.authorization).toEqual(verify.body.payment.authorization);
  });

  it('the settlement addendum names the transaction that was recorded, on Base Sepolia', () => {
    expect(settle.settlement).toEqual({ network: 'eip155:84532', transactionHash: tx.transactionHash });
    expect(tx.status).toBe('success');
    expect(settle.id).not.toBe(verify.id);
  });

  it('replays offline with every check passing, including the recorder and the settlement', async () => {
    const report = await replay(settle, {
      reader: new RecordedChainReader(calls(`settle-${letter}`)),
      settlementChecker: recordedChecker(tx),
    });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    expect(report.ok).toBe(true);
    const result = (name: string) => report.checks.find((c) => c.name === name)?.result;
    expect(result('settlement')).toBe('pass');
    expect(result('recorder.accountable')).toBe('pass');
    expect(result('recorder.signature')).toBe('pass');
    expect(result('chain.registry')).toBe('pass');
  });

  it('the verify receipt replays offline too, and carries no settlement to check', async () => {
    const report = await replay(verify, { reader: new RecordedChainReader(calls(`verify-${letter}`)) });
    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'settlement')?.result).toBe('skip');
  });

  it('the settlement check fails for a different transaction, and for a different payment', async () => {
    const other = read<TxRecord>(`settle-${letter === 'a' ? 'c' : 'a'}.tx.json`);
    // the other settlement's transaction is a real success, but it used another authorization
    const wrong = await replay(settle, {
      reader: new RecordedChainReader(calls(`settle-${letter}`)),
      settlementChecker: async (_s, auth) => confirmAuthorizationUsed(other, auth),
    });
    expect(wrong.checks.find((c) => c.name === 'settlement')?.result).toBe('fail');
    expect(wrong.ok).toBe(false);
  });

  it('matches what the CLI printed when it replayed the receipt live with --evm-rpc', () => {
    const printed = text(`settle-${letter}.replay-output.txt`);
    expect(printed).toContain(`receipt ${settle.id}`);
    expect(printed).toMatch(/PASS {2}settlement\s+the token emitted AuthorizationUsed/);
    expect(printed).toMatch(/PASS {2}recorder\.accountable/);
    expect(printed).toContain('result: PASS');
    expect(printed).not.toContain('FAIL');
  });
});

describe('the two settlements are different payments', () => {
  it('use different authorizations and different transactions', () => {
    const a = read<Receipt>('settle-a.json');
    const c = read<Receipt>('settle-c.json');
    expect(a.settlement?.transactionHash).not.toBe(c.settlement?.transactionHash);
    expect(a.body.payment.authorization?.nonce).not.toBe(c.body.payment.authorization?.nonce);
    expect(a.body.recovered?.address).toBe(c.body.recovered?.address);
  });
});

describe('the refusal after the payer agent was revoked (scenario b)', () => {
  const refusal = read<Receipt>('refusal-b.json');

  it('refuses with key_bound_no_active_agent, explains what became of the earlier agent, and is signed', async () => {
    expect(refusal.body.verdict).toEqual({ decision: 'refuse', reason: 'key_bound_no_active_agent' });
    expect(refusal.body.context?.classification).toBe('revoked');
    expect(refusal.settlement).toBeUndefined();
    expect(schemaErrors(refusal)).toEqual([]);
    expect(await verifyRecorderSignature(refusal)).toMatchObject({ present: true, ok: true });
  });

  it('replays offline with every check passing', async () => {
    const report = await replay(refusal, { reader: new RecordedChainReader(calls('refusal-b')) });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    expect(report.ok).toBe(true);
    expect(text('refusal-b.replay-output.txt')).toContain('result: PASS');
  });
});
