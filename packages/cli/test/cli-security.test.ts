import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generatePrivateKey } from 'viem/accounts';
import { EXIT, LIMITS, run, nodeContext, type CliContext } from '../src/index.js';
import { REQUIREMENTS, NOW, signedPayment } from '../../core/test/support/payments.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';

let dir: string;
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'allegedly-cli-security-'))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The real file reader of the CLI (size limits included), with captured output and an unreachable chain. */
function harness(env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const real = nodeContext();
  const ctx: CliContext = {
    ...real,
    env,
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    makeReader: () => new RecordedChainReader([]),
  };
  return { ctx, all: () => out.join('') + err.join('') };
}
const file = (name: string, content: string) => {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
};

describe('input size limits are enforced before reading', () => {
  it('rejects an oversized payment file', async () => {
    const h = harness();
    const big = file('big-payment.json', ' '.repeat(LIMITS.inputBytes + 1));
    expect(
      await run(['resolve', big, '--requirements', file('req.json', JSON.stringify(REQUIREMENTS))], h.ctx),
    ).toBe(EXIT.usage);
    expect(h.all()).toContain('at most');
  });

  it('rejects an oversized receipt file', async () => {
    const h = harness();
    const big = file('big-receipt.json', ' '.repeat(LIMITS.receiptBytes + 1));
    expect(await run(['replay', big], h.ctx)).toBe(EXIT.usage);
  });

  it('rejects a directory given as a file', async () => {
    const h = harness();
    expect(await run(['replay', dir], h.ctx)).toBe(EXIT.usage);
    expect(
      await run(['resolve', dir, '--requirements', file('req2.json', JSON.stringify(REQUIREMENTS))], h.ctx),
    ).toBe(EXIT.usage);
  });
});

describe('argument validation', () => {
  it('rejects a non-http EVM endpoint', async () => {
    const h = harness();
    const receipt = file(
      'r.json',
      JSON.stringify({ v: '1', id: 'a'.repeat(64), body: { type: 'allegedly-autonomous/receipt' } }),
    );
    expect(await run(['replay', receipt, '--evm-rpc', 'file:///etc/passwd'], h.ctx)).toBe(EXIT.usage);
    expect(await run(['replay', receipt, '--evm-rpc', 'not a url'], h.ctx)).toBe(EXIT.usage);
  });

  it('rejects an overlong --now and unknown options', async () => {
    const h = harness();
    const payment = file('p.json', '{}');
    const req = file('req3.json', JSON.stringify(REQUIREMENTS));
    expect(await run(['resolve', payment, '--requirements', req, '--now', '9'.repeat(400)], h.ctx)).toBe(
      EXIT.usage,
    );
    expect(await run(['resolve', payment, '--requirements', req, '--surprise'], h.ctx)).toBe(EXIT.usage);
  });

  it('rejects hostile requirements and policy files', async () => {
    const h = harness();
    const payment = file('p2.json', '{}');
    expect(await run(['resolve', payment, '--requirements', file('bad-req.json', '[]')], h.ctx)).toBe(
      EXIT.usage,
    );
    const req = file('req4.json', JSON.stringify(REQUIREMENTS));
    expect(
      await run(
        [
          'resolve',
          payment,
          '--requirements',
          req,
          '--policy',
          file(
            'bad-policy.json',
            '{"__proto__":{"x":1},"id":"p","version":"1","allowedNetworks":["eip155:84532"]}',
          ),
        ],
        h.ctx,
      ),
    ).toBe(EXIT.usage);
  });

  it('a hostile payment is refused (exit 1) and the chain is never consulted', async () => {
    const h = harness();
    const code = await run(
      [
        'resolve',
        file('hostile.json', JSON.stringify({ payload: { authorization: 'x', signature: 7 } })),
        '--requirements',
        file('req5.json', JSON.stringify(REQUIREMENTS)),
        '--now',
        String(NOW),
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.all()).toContain('malformed_payload');
  });
});

describe('the recorder key is never echoed', () => {
  const marker = 'MARKERSHOULDNEVERAPPEAR';

  it('a key file with the wrong content is reported without printing any of it', async () => {
    const h = harness({ AA_RECORDER_KEY_FILE: file('wrong.key', `${marker}\n`) });
    const p = await signedPayment();
    const code = await run(
      [
        'resolve',
        file('pay.json', JSON.stringify(p.paymentPayload)),
        '--requirements',
        file('req6.json', JSON.stringify(REQUIREMENTS)),
        '--now',
        String(NOW),
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.usage);
    expect(h.all()).not.toContain(marker);
  });

  it('a well-formed hex string that is not a valid key is reported without printing it', async () => {
    const zeros = `0x${'00'.repeat(32)}`;
    const h = harness({ AA_RECORDER_KEY_FILE: file('zero.key', `${zeros}\n`) });
    const p = await signedPayment();
    const code = await run(
      [
        'resolve',
        file('pay2.json', JSON.stringify(p.paymentPayload)),
        '--requirements',
        file('req7.json', JSON.stringify(REQUIREMENTS)),
        '--now',
        String(NOW),
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.usage);
    expect(h.all()).not.toContain(zeros);
    expect(h.all()).toContain('does not hold a valid');
  });

  it('a missing key file is reported without naming its content', async () => {
    const h = harness({ AA_RECORDER_KEY_FILE: join(dir, 'missing.key') });
    const p = await signedPayment();
    const code = await run(
      [
        'resolve',
        file('pay3.json', JSON.stringify(p.paymentPayload)),
        '--requirements',
        file('req8.json', JSON.stringify(REQUIREMENTS)),
        '--now',
        String(NOW),
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.usage);
  });

  it('with a valid key, neither the output nor the receipt contains the key', async () => {
    const key = generatePrivateKey();
    const h = harness({ AA_RECORDER_KEY_FILE: file('good.key', `${key}\n`) });
    const p = await signedPayment();
    const code = await run(
      [
        'resolve',
        file('pay4.json', JSON.stringify(p.paymentPayload)),
        '--requirements',
        file('req9.json', JSON.stringify(REQUIREMENTS)),
        '--now',
        String(NOW + 3600),
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.all()).toContain('signed by 0x');
    expect(h.all()).not.toContain(key);
    expect(h.all()).not.toContain(key.slice(2));
  });

  it('an oversized key file is refused before it is read', async () => {
    const h = harness({ AA_RECORDER_KEY_FILE: file('huge.key', 'a'.repeat(LIMITS.keyFileBytes + 1)) });
    const p = await signedPayment();
    const code = await run(
      [
        'resolve',
        file('pay5.json', JSON.stringify(p.paymentPayload)),
        '--requirements',
        file('req10.json', JSON.stringify(REQUIREMENTS)),
        '--now',
        String(NOW),
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.usage);
  });
});

describe('the help text uses the new binary name', () => {
  it('names allegedly everywhere and never aa', async () => {
    const h = harness();
    await run([], h.ctx);
    await run(['resolve', '--help'], h.ctx);
    await run(['replay', '--help'], h.ctx);
    const text = h.all();
    expect(text).toContain('allegedly resolve');
    expect(text).toContain('allegedly replay');
    expect(text).not.toMatch(/\baa (resolve|replay|<command>)/);
  });
});
