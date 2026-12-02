import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import { finalizeReceipt, recorderFromAccount, receiptId } from '../src/receipt.js';
import { replay } from '../src/replay.js';
import { resolve } from '../src/resolver.js';
import { validateReceipt } from '../src/receipt-validate.js';
import type { BlockInfo } from '../src/chain/reader.js';
import type { Receipt } from '../src/types.js';
import { FIXTURES_DIR, loadRecordedCase } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';
import { recorderAccount, receiptFor } from './support/receipts.js';
import { schemaErrors } from './support/schema.js';

const accountable = loadRecordedCase('accountable');
const input = {
  paymentPayload: accountable.paymentPayload,
  requirements: accountable.requirements,
  policy: accountable.policy,
  nowUnix: accountable.nowUnix,
};
const reader = () => new RecordedChainReader(accountable.calls);
const recordedBlock = accountable.calls.find((c) => c.method === 'finalizedBlock')!.result as BlockInfo;

/** Counts calls that reach the reader. */
function counting(inner: RecordedChainReader) {
  const counter = { calls: 0 };
  return {
    counter,
    reader: new Proxy(inner, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          counter.calls += 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    }),
  };
}

describe('resolve: admission before any chain read', () => {
  it('passes the recovered signer to the admission check, and releases the slot afterwards', async () => {
    let seen: { address: string; publicKey: string } | undefined;
    let released = 0;
    const out = await resolve({
      ...input,
      reader: reader(),
      admission: (signer) => {
        seen = signer;
        return { ok: true, release: () => void (released += 1) };
      },
    });
    expect(out.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(seen?.address.toLowerCase()).toBe(out.body.recovered?.address.toLowerCase());
    expect(seen?.publicKey).toBe(out.body.recovered?.publicKey);
    expect(released).toBe(1);
  });

  it('refuses with rate_limited, reads nothing, and records no chain', async () => {
    const { reader: spy, counter } = counting(reader());
    const out = await resolve({ ...input, reader: spy, admission: () => ({ ok: false, detail: 'payer' }) });
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'rate_limited', detail: 'payer' });
    expect(out.body.chain).toBeNull();
    expect(out.body.reads).toEqual([]);
    expect(out.body.recovered).not.toBeNull();
    expect(counter.calls).toBe(0);
  });

  it('fails closed when the admission check throws', async () => {
    const { reader: spy, counter } = counting(reader());
    const out = await resolve({
      ...input,
      reader: spy,
      admission: () => {
        throw new Error('broken');
      },
    });
    expect(out.verdict).toEqual({ decision: 'refuse', reason: 'rate_limited', detail: 'capacity' });
    expect(counter.calls).toBe(0);
  });

  it('is not called for a payment refused by a pre-check, and releases the slot when the chain fails', async () => {
    let called = false;
    const early = await resolve({
      ...input,
      nowUnix: input.nowUnix + 10_000,
      reader: reader(),
      admission: () => {
        called = true;
        return { ok: true, release: () => undefined };
      },
    });
    expect(early.verdict).toMatchObject({ reason: 'precheck_failed' });
    expect(called).toBe(false);

    let released = 0;
    const failed = await resolve({
      ...input,
      reader: new RecordedChainReader([]),
      admission: () => ({ ok: true, release: () => void (released += 1) }),
    });
    expect(failed.verdict).toMatchObject({ reason: 'chain_read_failed' });
    expect(released).toBe(1);
  });
});

describe('resolve: a block the caller already holds, and the settle marker', () => {
  it('uses the given block instead of asking the node for the latest', async () => {
    const noLatest = new RecordedChainReader(accountable.calls.filter((c) => c.method !== 'finalizedBlock'));
    const out = await resolve({ ...input, reader: noLatest, block: recordedBlock });
    expect(out.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(out.body.chain?.block.hash).toBe(recordedBlock.hash);
  });

  it('refuses a block that is not finalized', async () => {
    const out = await resolve({ ...input, reader: reader(), block: { ...recordedBlock, finalized: false } });
    expect(out.verdict).toMatchObject({ reason: 'chain_read_failed', detail: 'block_unavailable' });
  });

  it('records the settle marker inside the hashed body, so it changes the id', async () => {
    const plain = await resolve({ ...input, reader: reader() });
    const marked = await resolve({
      ...input,
      reader: reader(),
      settle: { mode: 'reread', verifyReceiptId: 'a'.repeat(64) },
    });
    expect(marked.body.settle).toEqual({ mode: 'reread', verifyReceiptId: 'a'.repeat(64) });
    expect(receiptId(marked.body)).not.toBe(receiptId(plain.body));
  });
});

describe('the receipt validator knows the new fields', () => {
  const base = async (): Promise<Receipt> => structuredClone(await receiptFor(accountable));
  const withBody = (r: Receipt, patch: Record<string, unknown>): Receipt =>
    ({ ...r, body: { ...r.body, ...patch } }) as Receipt;

  it('accepts a settle marker and a rate_limited verdict, and the JSON Schema agrees', async () => {
    const r = await base();
    const marked = withBody(r, { settle: { mode: 'reused', verifyReceiptId: 'b'.repeat(64) } });
    expect(validateReceipt(marked)).toEqual([]);
    expect(schemaErrors(marked)).toEqual([]);
    for (const detail of ['client', 'payer', 'capacity']) {
      const throttled = withBody(r, {
        chain: null,
        reads: [],
        decoded: null,
        verdict: { decision: 'refuse', reason: 'rate_limited', detail },
      });
      expect(validateReceipt(throttled)).toEqual([]);
      expect(schemaErrors(throttled)).toEqual([]);
    }
  });

  it.each([
    ['a settle marker with an unknown mode', { settle: { mode: 'later', verifyReceiptId: 'b'.repeat(64) } }],
    ['a settle marker with a malformed id', { settle: { mode: 'reused', verifyReceiptId: 'xyz' } }],
    [
      'a settle marker with an extra field',
      { settle: { mode: 'reused', verifyReceiptId: 'b'.repeat(64), extra: 1 } },
    ],
    ['a rate_limited verdict with no detail', { verdict: { decision: 'refuse', reason: 'rate_limited' } }],
    [
      'a rate_limited verdict with a bad detail',
      { verdict: { decision: 'refuse', reason: 'rate_limited', detail: 'everyone' } },
    ],
    [
      'an accepted rate_limited verdict',
      { verdict: { decision: 'accept', reason: 'rate_limited', detail: 'payer' } },
    ],
  ])('rejects %s, in the validator and in the schema', async (_label, patch) => {
    const bad = withBody(await base(), patch);
    expect(validateReceipt(bad).length).toBeGreaterThan(0);
    expect(schemaErrors(bad).length).toBeGreaterThan(0);
  });
});

describe('replay: a rate_limited receipt', () => {
  it('replays with the chain skipped, because the verdict is a seller decision', async () => {
    const out = await resolve({
      ...input,
      reader: reader(),
      admission: () => ({ ok: false, detail: 'client' }),
    });
    const receipt = await finalizeReceipt(out.body);
    const report = await replay(receipt, { reader: new RecordedChainReader([]) });
    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'chain')).toMatchObject({ result: 'skip' });
    expect(report.checks.find((c) => c.name === 'payment.verdict')?.result).toBe('pass');
  });
});

describe('replay: recorder.accountable, on real gate receipts', () => {
  // RECORDED: receipts made by the gate during a live run on Base Sepolia and the Concordium testnet. The recorder
  // key was bound to an account and registered as an agent before that run. The calls were recorded when the
  // receipt was replayed live.
  const dir = resolvePath(FIXTURES_DIR, 'gate');
  const settleReceipt = JSON.parse(readFileSync(resolvePath(dir, 'settle-receipt.json'), 'utf8')) as Receipt;
  const verifyReceipt = JSON.parse(readFileSync(resolvePath(dir, 'verify-receipt.json'), 'utf8')) as Receipt;
  const calls = (
    JSON.parse(readFileSync(resolvePath(dir, 'settle-replay-calls.json'), 'utf8')) as {
      calls: RecordedCall[];
    }
  ).calls;
  const check = (report: Awaited<ReturnType<typeof replay>>) =>
    report.checks.find((c) => c.name === 'recorder.accountable');

  it('the receipts are valid under the schema, and the settle receipt reuses the verify result', () => {
    expect(schemaErrors(settleReceipt)).toEqual([]);
    expect(schemaErrors(verifyReceipt)).toEqual([]);
    expect(settleReceipt.body.settle).toEqual({ mode: 'reused', verifyReceiptId: verifyReceipt.id });
    expect(verifyReceipt.body.settle).toBeUndefined();
    const { settle, ...rest } = settleReceipt.body;
    expect(settle).toBeDefined();
    expect(rest).toEqual(verifyReceipt.body);
    expect(receiptId(settleReceipt.body)).toBe(settleReceipt.id);
  });

  it('passes when the recorder key is a registered agent at the pinned block', async () => {
    const report = await replay(settleReceipt, { reader: new RecordedChainReader(calls) });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    expect(report.ok).toBe(true);
    expect(check(report)).toMatchObject({
      result: 'pass',
      detail: expect.stringContaining('bound to an active agent'),
    });
    expect(report.checks.find((c) => c.name === 'recorder.signature')?.result).toBe('pass');
  });

  it('is left out when asked, and then needs no recorder reads', async () => {
    const payerOnly = calls.filter(
      (c) =>
        c.method !== 'invoke' ||
        settleReceipt.body.reads.some(
          (r) => r.parameterHex === (c.args as { parameterHex: string }).parameterHex,
        ),
    );
    const report = await replay(settleReceipt, {
      reader: new RecordedChainReader(payerOnly),
      recorderAccountability: false,
    });
    expect(report.ok).toBe(true);
    expect(check(report)).toBeUndefined();
  });

  it('fails, rather than passing silently, when the recorder key cannot be resolved', async () => {
    const payerOnly = calls.filter(
      (c) =>
        c.method !== 'invoke' ||
        settleReceipt.body.reads.some(
          (r) => r.parameterHex === (c.args as { parameterHex: string }).parameterHex,
        ),
    );
    const report = await replay(settleReceipt, { reader: new RecordedChainReader(payerOnly) });
    expect(check(report)).toMatchObject({
      result: 'fail',
      detail: expect.stringContaining('could not resolve'),
    });
    expect(report.ok).toBe(false);
  });

  it('does not call the recorder accountable on registries the verifier does not trust', async () => {
    // A forged receipt can name registry contracts its author deployed. The verifier decides which contracts count.
    const elsewhere = {
      keyRegistry: { index: '1', subindex: '0' },
      agentRegistry: { index: '2', subindex: '0' },
    };
    const report = await replay(settleReceipt, {
      reader: new RecordedChainReader(calls),
      trustedRegistry: elsewhere,
    });
    expect(report.checks.find((c) => c.name === 'chain.registry')).toMatchObject({
      result: 'warn',
      detail: expect.stringContaining('does not trust'),
    });
    expect(check(report)).toMatchObject({
      result: 'warn',
      detail: expect.stringContaining('does not trust'),
    });
    expect(report.ok).toBe(true); // a warning, not tampering: every recomputed fact still holds
    const trusted = await replay(settleReceipt, { reader: new RecordedChainReader(calls) });
    expect(trusted.checks.find((c) => c.name === 'chain.registry')?.result).toBe('pass');
  });

  it('skips it when the signature does not verify, since there is no key to resolve', async () => {
    const forged = { ...settleReceipt, recorderSignature: `0x${'11'.repeat(65)}` } as Receipt;
    const report = await replay(forged, { reader: new RecordedChainReader(calls) });
    expect(report.checks.find((c) => c.name === 'recorder.signature')?.result).toBe('fail');
    expect(check(report)).toMatchObject({ result: 'skip' });
  });

  it('skips it for an unsigned receipt and for a receipt that pins no block', async () => {
    const unsigned = await receiptFor(accountable, { sign: false });
    expect(check(await replay(unsigned, { reader: reader() }))).toMatchObject({
      result: 'skip',
      detail: 'the receipt is not signed',
    });

    const early = await resolve({
      ...input,
      nowUnix: input.nowUnix + 10_000,
      reader: reader(),
      recorder: { address: recorderAccount.address },
    });
    const noChain = await finalizeReceipt(early.body, { recorder: recorderFromAccount(recorderAccount) });
    const report = await replay(noChain, { reader: new RecordedChainReader([]) });
    expect(check(report)).toMatchObject({ result: 'skip', detail: expect.stringContaining('pins no block') });
    expect(report.ok).toBe(true);
  });
});
