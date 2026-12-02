import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { finalizeReceipt, recorderFromAccount, recorderMessage, withSettlement } from '../src/receipt.js';
import { replay, type ReplayReport } from '../src/replay.js';
import { resolve } from '../src/resolver.js';
import { confirmAuthorizationUsed, AUTHORIZATION_USED_TOPIC } from '../src/settlement.js';
import type { Receipt } from '../src/types.js';
import { FIXTURES_DIR, loadRecordedCase, loadRecordedCases, type RecordedCase } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';
import { receiptFor, recorderAccount } from './support/receipts.js';
import { NOW, REQUIREMENTS, signedPayment } from './support/payments.js';

// The node is replaced by responses RECORDED from the live Concordium testnet, including the replay reads.
const readerFor = (c: RecordedCase, calls: RecordedCall[] = c.calls) => new RecordedChainReader(calls);
const failed = (report: ReplayReport) => report.checks.filter((c) => c.result === 'fail').map((c) => c.name);
const result = (report: ReplayReport, name: string) => report.checks.find((c) => c.name === name)?.result;

/** Re-computes the id after a deliberate change, so only the check under test can fail. */
async function remade(receipt: Receipt, change: (body: Receipt['body']) => void): Promise<Receipt> {
  const body = structuredClone(receipt.body);
  change(body);
  return finalizeReceipt(body, { recorder: recorderFromAccount(recorderAccount) });
}

describe('replay of receipts built from recorded live responses', () => {
  describe.each(loadRecordedCases().map((c) => [c.name, c] as const))('%s', (_name, c) => {
    it('passes every check', async () => {
      // These recordings predate the recorder.accountable check, so they hold no reads of the recorder's own
      // key. That check is covered against recordings made for it in recorder-accountable.test.ts.
      const report = await replay(await receiptFor(c), {
        reader: readerFor(c),
        recorderAccountability: false,
      });
      expect(failed(report)).toEqual([]);
      expect(report.ok).toBe(true);
      expect(result(report, 'receipt.id')).toBe('pass');
      expect(result(report, 'policy.hash')).toBe('pass');
      expect(result(report, 'payment.snapshot')).toBe('pass');
      expect(result(report, 'payment.signer')).toBe('pass');
      expect(result(report, 'chain.genesis')).toBe('pass');
      expect(result(report, 'chain.block')).toBe('pass');
      expect(result(report, 'verdict.reevaluated')).toBe('pass');
      expect(result(report, 'recorder.signature')).toBe('pass');
    });
  });

  it('checks the module, parameter and return bytes of every read', async () => {
    const c = loadRecordedCase('context-revoked');
    const report = await replay(await receiptFor(c), { reader: readerFor(c) });
    for (const read of ['ownerOfKey', 'agentByExternalReference', 'agentOf']) {
      for (const part of ['module', 'parameter', 'return'])
        expect(result(report, `read.${read}.${part}`)).toBe('pass');
    }
  });

  it('re-evaluates the context classification from the recorded agentOf bytes', async () => {
    const c = loadRecordedCase('context-transferred');
    const report = await replay(await receiptFor(c), { reader: readerFor(c) });
    expect(report.checks.find((k) => k.name === 'verdict.reevaluated')?.detail).toContain(
      'context is transferred',
    );
  });
});

describe('replay detects tampering', () => {
  const c = loadRecordedCase('accountable');

  it('a body edited after the id was computed', async () => {
    const receipt = await receiptFor(c);
    const edited = structuredClone(receipt);
    edited.body.observedAtUnix = '1';
    const report = await replay(edited, { reader: readerFor(c) });
    expect(result(report, 'receipt.id')).toBe('fail');
    expect(report.ok).toBe(false);
  });

  it('a changed return value, with the id recomputed', async () => {
    const receipt = await remade(await receiptFor(c), (b) => {
      b.reads[0]!.returnHex =
        b.reads[0]!.returnHex.slice(0, -2) + (b.reads[0]!.returnHex.endsWith('00') ? '01' : '00');
    });
    const report = await replay(receipt, { reader: readerFor(c) });
    expect(result(report, 'receipt.id')).toBe('pass');
    expect(result(report, 'read.ownerOfKey.return')).toBe('fail');
    expect(result(report, 'verdict.reevaluated')).toBe('fail');
  });

  it('a changed module reference', async () => {
    const receipt = await remade(await receiptFor(c), (b) => {
      b.reads[1]!.moduleRef = '00'.repeat(32);
    });
    const report = await replay(receipt, { reader: readerFor(c) });
    expect(result(report, 'read.agentByExternalReference.module')).toBe('fail');
  });

  it('a read about a different key', async () => {
    const receipt = await remade(await receiptFor(c), (b) => {
      b.reads[0]!.parameterHex = b.reads[0]!.parameterHex.slice(0, -2) + 'ff';
    });
    const report = await replay(receipt, { reader: readerFor(c) });
    expect(result(report, 'read.ownerOfKey.parameter')).toBe('fail');
  });

  it('a verdict that does not follow from the recorded bytes', async () => {
    const receipt = await remade(await receiptFor(c), (b) => {
      b.verdict = { decision: 'refuse', reason: 'owner_mismatch' };
    });
    const report = await replay(receipt, { reader: readerFor(c) });
    expect(result(report, 'verdict.reevaluated')).toBe('fail');
    expect(result(report, 'payment.verdict')).toBe('pass'); // the payment itself is fine; the chain-level verdict is what is wrong
  });

  it('a changed payment signature', async () => {
    const receipt = await remade(await receiptFor(c), (b) => {
      b.payment.signature = `0x${'11'.repeat(65)}`;
    });
    const report = await replay(receipt, { reader: readerFor(c) });
    expect(result(report, 'payment.signer')).toBe('fail');
    expect(result(report, 'payment.verdict')).toBe('fail');
  });

  it('a policy edited without updating its hash', async () => {
    const receipt = await remade(await receiptFor(c), (b) => {
      b.policy = { ...b.policy, id: 'edited' };
    });
    expect(result(await replay(receipt, { reader: readerFor(c) }), 'policy.hash')).toBe('fail');
  });

  it('a block that is not finalized, a different slot time, or a different genesis', async () => {
    const mutate = (change: (calls: RecordedCall[]) => void) => {
      const calls = structuredClone(c.calls);
      change(calls);
      return calls;
    };
    const receipt = await receiptFor(c);
    const notFinal = mutate((calls) => {
      const info = calls.find((k) => k.method === 'blockInfo')!;
      (info.result as { finalized: boolean }).finalized = false;
    });
    expect(result(await replay(receipt, { reader: readerFor(c, notFinal) }), 'chain.block')).toBe('fail');
    const otherTime = mutate((calls) => {
      const info = calls.find((k) => k.method === 'blockInfo')!;
      (info.result as { slotTime: string }).slotTime = '2020-01-01T00:00:00.000Z';
    });
    expect(result(await replay(receipt, { reader: readerFor(c, otherTime) }), 'chain.block')).toBe('fail');
    const otherChain = mutate((calls) => {
      calls.find((k) => k.method === 'genesisHash')!.result = '00'.repeat(32);
    });
    expect(result(await replay(receipt, { reader: readerFor(c, otherChain) }), 'chain.genesis')).toBe('fail');
  });

  it('a node that cannot serve the pinned block fails the read checks without throwing', async () => {
    const receipt = await receiptFor(c);
    const report = await replay(receipt, { reader: readerFor(c, []) });
    expect(report.ok).toBe(false);
    expect(failed(report)).toContain('chain.block');
  });
});

describe('replay of the recorder signature', () => {
  const c = loadRecordedCase('accountable');

  it('fails for a signature by a key other than the recorder in the body', async () => {
    const receipt = await receiptFor(c);
    const stranger = privateKeyToAccount(generatePrivateKey());
    const forged: Receipt = {
      ...receipt,
      recorderSignature: await stranger.signMessage({ message: recorderMessage(receipt.id) }),
    };
    expect(result(await replay(forged, { reader: readerFor(c) }), 'recorder.signature')).toBe('fail');
  });

  it('is skipped for an unsigned receipt with no recorder', async () => {
    const receipt = await receiptFor(c, { sign: false });
    expect(result(await replay(receipt, { reader: readerFor(c) }), 'recorder.signature')).toBe('skip');
  });
});

describe('replay of refusals that never reached the chain', () => {
  const untouched = () => new RecordedChainReader([]);

  it('an expired payment replays: the payment-level outcome reproduces and the chain check is skipped', async () => {
    const p = await signedPayment();
    const { body } = await resolve({
      paymentPayload: p.paymentPayload,
      requirements: REQUIREMENTS,
      reader: untouched(),
      nowUnix: NOW + 3600,
    });
    const report = await replay(await finalizeReceipt(body), { reader: untouched() });
    expect(report.ok).toBe(true);
    expect(result(report, 'payment.verdict')).toBe('pass');
    expect(result(report, 'chain')).toBe('skip');
  });

  it('moving the recorded clock so that the payment looks valid fails the replay', async () => {
    const p = await signedPayment();
    const { body } = await resolve({
      paymentPayload: p.paymentPayload,
      requirements: REQUIREMENTS,
      reader: untouched(),
      nowUnix: NOW + 3600,
    });
    const edited = { ...body, observedAtUnix: String(NOW) };
    const report = await replay(await finalizeReceipt(edited), { reader: untouched() });
    expect(result(report, 'payment.verdict')).toBe('fail');
  });

  it('a signature mismatch replays with the recovered key', async () => {
    const p = await signedPayment();
    const forged = structuredClone(p.paymentPayload);
    forged.payload.authorization.nonce = `0x${'cd'.repeat(32)}`;
    const { body } = await resolve({
      paymentPayload: forged,
      requirements: REQUIREMENTS,
      reader: untouched(),
      nowUnix: NOW,
    });
    expect(body.verdict.reason).toBe('signature_mismatch');
    const report = await replay(await finalizeReceipt(body), { reader: untouched() });
    expect(report.ok).toBe(true);
  });

  it('a receipt that needs chain reads but records none fails', async () => {
    const receipt = await remade(await receiptFor(loadRecordedCase('accountable')), (b) => {
      b.chain = null;
      b.reads = [];
    });
    const report = await replay(receipt, { reader: untouched() });
    expect(result(report, 'chain')).toBe('fail');
  });
});

describe('replay of the settlement addendum', () => {
  // RECORDED from Base Sepolia: a real settlement receipt. The checker used here reads that recorded transaction.
  const tx = JSON.parse(
    readFileSync(resolvePath(FIXTURES_DIR, 'recorded/base-sepolia-settlement.json'), 'utf8'),
  ) as {
    transactionHash: `0x${string}`;
    payer: string;
    asset: string;
    status: string;
    logs: { address: string; topics: string[] }[];
  };
  const c = loadRecordedCase('accountable');
  const checker = async (_s: unknown, auth: { asset: string; from: string; nonce: string }) =>
    confirmAuthorizationUsed(tx, auth);
  const settlement = { network: 'eip155:84532', transactionHash: tx.transactionHash };

  it('is skipped when no EVM endpoint was supplied', async () => {
    const receipt = withSettlement(await receiptFor(c), settlement);
    expect(result(await replay(receipt, { reader: readerFor(c) }), 'settlement')).toBe('skip');
  });

  it('fails when the settlement transaction used a different nonce than this authorization', async () => {
    const receipt = withSettlement(await receiptFor(c), settlement);
    expect(
      result(await replay(receipt, { reader: readerFor(c), settlementChecker: checker }), 'settlement'),
    ).toBe('fail');
  });

  it('passes when the settlement transaction used this authorization nonce', async () => {
    const nonce = tx.logs.find((l) => l.topics[0] === AUTHORIZATION_USED_TOPIC)!.topics[2]!;
    const base = await receiptFor(c);
    const matched = await remade(base, (b) => {
      b.payment.authorization = { ...b.payment.authorization!, from: tx.payer, nonce };
    });
    const receipt = withSettlement(matched, settlement);
    const report = await replay(receipt, { reader: readerFor(c), settlementChecker: checker });
    expect(result(report, 'settlement')).toBe('pass');
  });
});
