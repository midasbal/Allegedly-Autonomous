import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { EXIT, decodePaymentText, run, type CliContext } from '../src/index.js';
import { loadRecordedCase } from '../../core/test/support/fixtures.js';
import { NOW, REQUIREMENTS, signedPayment } from '../../core/test/support/payments.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';

let dir: string;
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'allegedly-cli-test-'))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function harness(options: { env?: Record<string, string>; reader?: RecordedChainReader } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    env: options.env ?? {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: async (p) => readFileSync(p, 'utf8'),
    writeText: async (p, t) => writeFileSync(p, t),
    // an unreachable reader by default: commands that must not touch the chain fail loudly if they try
    makeReader: () => options.reader ?? new RecordedChainReader([]),
  };
  return { ctx, out: () => out.join(''), err: () => err.join('') };
}
const file = (name: string, content: unknown) => {
  const path = join(dir, name);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
};

describe('usage and exit codes', () => {
  it('prints help and exits 2 without a command', async () => {
    const h = harness();
    expect(await run([], h.ctx)).toBe(EXIT.usage);
    expect(h.out()).toContain('resolve');
    expect(h.out()).toContain('replay');
  });
  it('prints help and exits 0 for --help', async () => {
    const h = harness();
    expect(await run(['--help'], h.ctx)).toBe(EXIT.ok);
  });
  it('rejects an unknown command', async () => {
    const h = harness();
    expect(await run(['frobnicate'], h.ctx)).toBe(EXIT.usage);
    expect(h.err()).toContain('unknown command');
  });
  it('resolve requires a payment file and --requirements', async () => {
    const h = harness();
    expect(await run(['resolve'], h.ctx)).toBe(EXIT.usage);
    expect(h.err()).toContain('--requirements');
  });
  it('resolve rejects a malformed --prior-token and --now', async () => {
    const h = harness();
    const payment = file('p.json', {});
    const req = file('r.json', REQUIREMENTS);
    expect(await run(['resolve', payment, '--requirements', req, '--prior-token', 'xyz'], h.ctx)).toBe(
      EXIT.usage,
    );
    expect(await run(['resolve', payment, '--requirements', req, '--now', 'soon'], h.ctx)).toBe(EXIT.usage);
  });
  it('resolve reports an unreadable file and an invalid policy as usage errors', async () => {
    const h = harness();
    expect(
      await run(
        ['resolve', join(dir, 'missing.json'), '--requirements', file('r2.json', REQUIREMENTS)],
        h.ctx,
      ),
    ).toBe(EXIT.usage);
    const bad = file('bad-policy.json', { id: 'p' });
    expect(
      await run(
        ['resolve', file('p2.json', {}), '--requirements', file('r3.json', REQUIREMENTS), '--policy', bad],
        h.ctx,
      ),
    ).toBe(EXIT.usage);
  });
  it('replay requires a receipt that looks like a receipt', async () => {
    const h = harness();
    expect(await run(['replay'], h.ctx)).toBe(EXIT.usage);
    expect(await run(['replay', file('not-a-receipt.json', { hello: 'world' })], h.ctx)).toBe(EXIT.usage);
  });
});

describe('decodePaymentText', () => {
  it('reads JSON and the base64 form carried in the PAYMENT-SIGNATURE header', () => {
    const payload = { x402Version: 2, payload: { signature: '0x00' } };
    expect(decodePaymentText(JSON.stringify(payload))).toEqual(payload);
    expect(decodePaymentText(Buffer.from(JSON.stringify(payload)).toString('base64'))).toEqual(payload);
    expect(() => decodePaymentText('%%%')).toThrow('neither JSON nor');
  });
});

describe('resolve and replay without touching the chain', () => {
  it('refuses an expired payment, signs the receipt with the recorder key from the environment, and replays it', async () => {
    const p = await signedPayment();
    const recorderKey = generatePrivateKey(); // throwaway, written only to a temporary directory
    const recorder = privateKeyToAccount(recorderKey);
    const keyPath = file('recorder.key', `${recorderKey}\n`);
    const h = harness({ env: { AA_RECORDER_KEY_FILE: keyPath } });
    const code = await run(
      [
        'resolve',
        file('pay.json', p.paymentPayload),
        '--requirements',
        file('req.json', REQUIREMENTS),
        '--now',
        String(NOW + 3600),
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.err()).toContain('refuse: precheck_failed (expired)');
    const receipt = JSON.parse(h.out()) as {
      id: string;
      recorderSignature: string;
      body: { recorder: { address: string }; verdict: { reason: string } };
    };
    expect(receipt.body.verdict.reason).toBe('precheck_failed');
    expect(receipt.body.recorder.address).toBe(recorder.address);
    expect(receipt.recorderSignature).toMatch(/^0x[0-9a-f]{130}$/);

    const replayOut = harness();
    expect(await run(['replay', file('receipt.json', h.out())], replayOut.ctx)).toBe(EXIT.ok);
    expect(replayOut.out()).toContain('PASS  recorder.signature');
    expect(replayOut.out()).toContain('result: PASS');
  });

  it('replay exits 1 when a check fails', async () => {
    const p = await signedPayment();
    const h = harness();
    await run(
      [
        'resolve',
        file('pay2.json', p.paymentPayload),
        '--requirements',
        file('req2.json', REQUIREMENTS),
        '--now',
        String(NOW + 3600),
      ],
      h.ctx,
    );
    const receipt = JSON.parse(h.out()) as { body: { observedAtUnix: string } };
    receipt.body.observedAtUnix = '1'; // edited after the id was computed
    const r = harness();
    expect(await run(['replay', file('edited.json', receipt)], r.ctx)).toBe(EXIT.refused);
    expect(r.out()).toContain('FAIL  receipt.id');
    expect(r.out()).toContain('result: FAIL');
  });
});

describe('resolve and replay over recorded real chain responses', () => {
  // RECORDED from the live Concordium testnet; the CLI runs unchanged with the node replaced by the recording.
  const c = loadRecordedCase('accountable');

  it('resolves an accountable payment (exit 0) and writes the receipt to --out', async () => {
    const h = harness({ reader: new RecordedChainReader(c.calls) });
    const out = join(dir, 'accountable-receipt.json');
    const code = await run(
      [
        'resolve',
        file('rec-pay.json', c.paymentPayload),
        '--requirements',
        file('rec-req.json', c.requirements),
        '--policy',
        file('rec-policy.json', c.policy),
        '--now',
        String(c.nowUnix),
        '--out',
        out,
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.ok);
    expect(h.err()).toContain('accept: accountable at finalized block');
    expect(h.err()).toContain('unsigned');
    const receipt = JSON.parse(readFileSync(out, 'utf8')) as {
      id: string;
      body: { verdict: { reason: string } };
    };
    expect(receipt.body.verdict.reason).toBe('accountable');

    const r = harness({ reader: new RecordedChainReader(c.calls) });
    expect(await run(['replay', out, '--json'], r.ctx)).toBe(EXIT.ok);
    const report = JSON.parse(r.out()) as {
      ok: boolean;
      receiptId: string;
      checks: { name: string; result: string }[];
    };
    expect(report.ok).toBe(true);
    expect(report.receiptId).toBe(receipt.id);
    expect(report.checks.filter((k) => k.result === 'fail')).toEqual([]);
    expect(report.checks.map((k) => k.name)).toContain('read.ownerOfKey.return');
  });

  it('exits 1 for a refusal found on the chain', async () => {
    const revoked = loadRecordedCase('key-revoked');
    const h = harness({ reader: new RecordedChainReader(revoked.calls) });
    const code = await run(
      [
        'resolve',
        file('rev-pay.json', revoked.paymentPayload),
        '--requirements',
        file('rev-req.json', revoked.requirements),
        '--policy',
        file('rev-policy.json', revoked.policy),
        '--now',
        String(revoked.nowUnix),
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.err()).toContain('refuse: key_revoked');
  });
});

describe('replay and the recorder check, over recorded real chain responses', () => {
  // RECORDED from the live Concordium testnet: a real gate receipt signed by a registered recorder, and the
  // earlier live fixture signed by a recorder that was never registered.
  const fixtures = (...parts: string[]) => join(__dirname, '../../core/test/fixtures', ...parts);
  const calls = (path: string) =>
    (
      JSON.parse(readFileSync(path, 'utf8')) as {
        calls: ConstructorParameters<typeof RecordedChainReader>[0];
      }
    ).calls;

  it('prints PASS for a recorder that was a registered agent, and the check can be switched off', async () => {
    const receipt = fixtures('gate', 'settle-receipt.json');
    const reader = () => new RecordedChainReader(calls(fixtures('gate', 'settle-replay-calls.json')));
    const on = harness({ reader: reader() });
    expect(await run(['replay', receipt], on.ctx)).toBe(EXIT.ok);
    expect(on.out()).toMatch(/PASS {2}recorder\.accountable/);

    const payerOnly = calls(fixtures('gate', 'settle-replay-calls.json')).filter(
      (c) => c.method !== 'invoke' || (c.args as { parameterHex: string }).parameterHex.length > 0,
    );
    const off = harness({ reader: new RecordedChainReader(payerOnly) });
    expect(await run(['replay', receipt, '--no-recorder-check'], off.ctx)).toBe(EXIT.ok);
    expect(off.out()).not.toContain('recorder.accountable');
  });

  it('prints WARN, and still exits 0, for a recorder that was not registered', async () => {
    const receipt = fixtures('live', 'receipt.json');
    const h = harness({ reader: new RecordedChainReader(calls(fixtures('live', 'replay-calls.json'))) });
    expect(await run(['replay', receipt], h.ctx)).toBe(EXIT.ok);
    expect(h.out()).toMatch(/WARN {2}recorder\.accountable .*key_not_bound/);
    expect(h.out()).toContain('result: PASS');
  });
});
