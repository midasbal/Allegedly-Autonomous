import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { EXIT, LIMITS, nodeContext, run, type CliContext } from '../src/index.js';
import { loadRecordedCase } from '../../core/test/support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from '../../core/test/support/recorded-reader.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(here, 'fixtures/bind');

const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const ACCOUNT = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const OTHER_ACCOUNT = '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G';
// A fixed, publicly known test key (0x01 repeated). It is not a secret and holds nothing.
const KEY = `0x${'01'.repeat(32)}` as const;
const agent = privateKeyToAccount(KEY);
const NOW = new Date('2026-12-02T09:30:15.123Z');

let dir: string;
let counter = 0;
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'allegedly-bind-test-'))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fresh = (name: string): string => join(dir, `${counter++}-${name}`);
const put = (name: string, content: unknown): string => {
  const path = fresh(name);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return path;
};
const keyFile = (key = KEY): string => {
  const path = fresh('key');
  writeFileSync(path, `${key}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
};

interface Options {
  env?: Record<string, string>;
  reader?: RecordedChainReader;
  /** The answer to the confirmation question. Absent: the context cannot ask. */
  answer?: boolean;
}

/** A real file system, the real size limits and regular-file check of nodeContext, a fixed clock. */
function harness(options: Options = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const real = nodeContext();
  const ctx: CliContext = {
    ...real,
    env: options.env ?? {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    now: () => NOW,
    makeReader: () => options.reader ?? new RecordedChainReader([]),
    ...(options.answer === undefined
      ? {}
      : {
          confirm: async (prompt: string) => {
            asked.push(prompt);
            return options.answer === true;
          },
        }),
  };
  // the real context would ask on a terminal; without an answer here it must behave like a context with no terminal
  if (options.answer === undefined) delete (ctx as { confirm?: unknown }).confirm;
  return {
    ctx,
    out: () => out.join(''),
    err: () => err.join(''),
    all: () => out.join('') + err.join(''),
    asked,
  };
}

const makeRequest = async (extra: string[] = []): Promise<string> => {
  const path = fresh('request.json');
  const h = harness();
  expect(
    await run(
      ['bind', 'request', '--account', ACCOUNT, '--label', 'unit test', '--out', path, ...extra],
      h.ctx,
    ),
  ).toBe(EXIT.ok);
  return path;
};
const makeProof = async (): Promise<{ path: string; value: Record<string, any> }> => {
  const request = await makeRequest();
  const path = fresh('proof.json');
  const h = harness();
  expect(await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', path, '--yes'], h.ctx)).toBe(
    EXIT.ok,
  );
  return { path, value: JSON.parse(readFileSync(path, 'utf8')) as Record<string, any> };
};
const rewrite = (value: Record<string, any>, change: (v: Record<string, any>) => void): string => {
  const copy = JSON.parse(JSON.stringify(value)) as Record<string, any>;
  change(copy);
  return put('edited.json', copy);
};

describe('bind: usage', () => {
  it('lists the subcommands, and refuses a missing or unknown one with exit 2', async () => {
    const h = harness();
    expect(await run(['bind', '--help'], h.ctx)).toBe(EXIT.ok);
    for (const word of ['request', 'sign', 'verify', 'status']) expect(h.out()).toContain(`bind ${word}`);
    expect(await run(['bind'], harness().ctx)).toBe(EXIT.usage);
    expect(await run(['bind', 'frobnicate'], harness().ctx)).toBe(EXIT.usage);
  });
  it('is listed in the top-level help', async () => {
    const h = harness();
    await run(['--help'], h.ctx);
    expect(h.out()).toContain('bind');
  });
});

describe('bind request', () => {
  it('writes a request for the testnet registry, with the clock and the label, and no key', async () => {
    const path = fresh('r.json');
    const h = harness();
    expect(
      await run(['bind', 'request', '--account', ACCOUNT, '--label', 'prod agent', '--out', path], h.ctx),
    ).toBe(EXIT.ok);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      v: 2,
      concordiumAccount: ACCOUNT,
      genesisHash: GENESIS,
      keyRegistry: { index: '12801', subindex: '0' },
      namespace: 'eip155:84532',
      scheme: 'ethereum-personal-sign',
      label: 'prod agent',
      createdAt: '2026-12-02T09:30:15Z',
    });
  });

  it('prints to standard output without --out, and never overwrites a file', async () => {
    const h = harness();
    expect(await run(['bind', 'request', '--account', ACCOUNT, '--label', 'x'], h.ctx)).toBe(EXIT.ok);
    expect(JSON.parse(h.out())).toMatchObject({ concordiumAccount: ACCOUNT });
    const existing = put('existing.json', 'keep me');
    const again = harness();
    expect(
      await run(['bind', 'request', '--account', ACCOUNT, '--label', 'x', '--out', existing], again.ctx),
    ).toBe(EXIT.usage);
    expect(readFileSync(existing, 'utf8')).toBe('keep me');
  });

  it.each([
    ['an unknown network', ['--network', 'devnet'], 'unknown network'],
    [
      'mainnet, where this project binds nothing',
      ['--network', 'mainnet'],
      'binding on mainnet is refused: this project binds nothing on mainnet',
    ],
    ['a malformed account', ['--account', 'not-an-account'], 'valid Concordium account'],
    ['an account with a bad checksum', ['--account', `${ACCOUNT.slice(0, -1)}A`], 'valid Concordium account'],
    ['an unsafe label', ['--label', 'a\u001b[2Jb'], 'plain characters'],
    ['a label that is too long', ['--label', 'x'.repeat(81)], 'plain characters'],
    ['a stray argument', ['extra'], 'options only'],
  ])('refuses %s with exit 2', async (_name, extra, message) => {
    const h = harness();
    const args = ['bind', 'request', '--account', ACCOUNT, '--label', 'x', ...extra];
    expect(await run(args, h.ctx)).toBe(EXIT.usage);
    expect(h.err()).toContain(message);
  });

  it('requires an account and a label', async () => {
    expect(await run(['bind', 'request', '--label', 'x'], harness().ctx)).toBe(EXIT.usage);
    expect(await run(['bind', 'request', '--account', ACCOUNT], harness().ctx)).toBe(EXIT.usage);
  });
});

describe('bind: the namespace', () => {
  const requestWith = async (extra: string[], env: Record<string, string> = {}) => {
    const h = harness({ env });
    const code = await run(['bind', 'request', '--account', ACCOUNT, '--label', 'ns', ...extra], h.ctx);
    return {
      code,
      h,
      json: code === EXIT.ok && h.out() !== '' ? (JSON.parse(h.out()) as Record<string, any>) : undefined,
    };
  };

  it('defaults to eip155:<chain id>, never to the legacy bare namespace', async () => {
    const r = await requestWith([]);
    expect(r.json).toMatchObject({ v: 2, namespace: 'eip155:84532' });
    expect(r.h.err()).toBe('');
  });

  it.each([
    ['--chain-id', ['--chain-id', '8453'], {}, 'eip155:8453'],
    ['--namespace', ['--namespace', 'eip155:1'], {}, 'eip155:1'],
    ['AA_PAYMENT_NETWORK', [], { AA_PAYMENT_NETWORK: 'eip155:8453' }, 'eip155:8453'],
    [
      '--chain-id over AA_PAYMENT_NETWORK',
      ['--chain-id', '10'],
      { AA_PAYMENT_NETWORK: 'eip155:8453' },
      'eip155:10',
    ],
  ])('takes the namespace from %s', async (_name, flags, env, expected) => {
    const r = await requestWith(flags, env);
    expect(r.code).toBe(EXIT.ok);
    expect(r.json?.['namespace']).toBe(expected);
  });

  it('writes the legacy bare namespace only with --legacy-namespace, and says it is legacy', async () => {
    const r = await requestWith(['--legacy-namespace']);
    expect(r.json).toMatchObject({ v: 2, namespace: 'eip155' });
    expect(r.h.err()).toContain('legacy');
    expect(r.h.err()).toContain('eip155:<chain id>');
  });

  it.each([
    ['the bare namespace given as --namespace', ['--namespace', 'eip155'], {}, 'legacy'],
    [
      '--legacy-namespace with --chain-id',
      ['--legacy-namespace', '--chain-id', '1'],
      {},
      'cannot be combined',
    ],
    [
      '--legacy-namespace with --namespace',
      ['--legacy-namespace', '--namespace', 'eip155:1'],
      {},
      'cannot be combined',
    ],
    ['--namespace with --chain-id', ['--namespace', 'eip155:1', '--chain-id', '1'], {}, 'not both'],
    ['a non-numeric chain id', ['--chain-id', 'base'], {}, 'decimal number'],
    ['a chain id with a leading zero', ['--chain-id', '084532'], {}, 'decimal number'],
    ['a malformed namespace', ['--namespace', 'eip155:01'], {}, 'eip155:<chain id>'],
    ['another namespace family', ['--namespace', 'solana:mainnet'], {}, 'eip155:<chain id>'],
    ['a malformed AA_PAYMENT_NETWORK', [], { AA_PAYMENT_NETWORK: 'base-sepolia' }, 'AA_PAYMENT_NETWORK'],
  ])('refuses %s with exit 2', async (_name, flags, env, message) => {
    const r = await requestWith(flags, env);
    expect(r.code).toBe(EXIT.usage);
    expect(r.h.err()).toContain(message);
  });

  it('sign shows the namespace, and its consent line names the owner of the account, not whoever holds the proof', async () => {
    const request = await makeRequest(['--chain-id', '8453']);
    const h = harness();
    expect(
      await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', fresh('p.json'), '--yes'], h.ctx),
    ).toBe(EXIT.ok);
    expect(h.out()).toContain('eip155:8453 / ethereum-personal-sign');
    expect(h.out()).toContain('the owner of that account can bind this key to it at any time');
    expect(h.out()).not.toContain('whoever holds');
    expect(h.out()).not.toContain('legacy namespace');
  });

  it('sign marks a legacy request as legacy, and the proof it writes still verifies', async () => {
    const request = await makeRequest(['--legacy-namespace']);
    const proofPath = fresh('p.json');
    const h = harness();
    expect(
      await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', proofPath, '--yes'], h.ctx),
    ).toBe(EXIT.ok);
    expect(h.out()).toContain('(legacy namespace)');
    expect(h.err()).toContain('legacy');
    const verify = harness();
    expect(await run(['bind', 'verify', proofPath], verify.ctx)).toBe(EXIT.ok);
    expect(verify.out()).toMatch(/PASS\s+namespace\s+namespace is eip155 \(legacy/);
  });

  it('verify passes a CAIP-2 proof, and fails it against another expected namespace', async () => {
    const { path } = await makeProof();
    const ok = harness();
    expect(await run(['bind', 'verify', path, '--namespace', 'eip155:84532'], ok.ctx)).toBe(EXIT.ok);
    expect(ok.out()).toMatch(/PASS\s+namespace\s+namespace is eip155:84532/);
    const other = harness();
    expect(await run(['bind', 'verify', path, '--namespace', 'eip155:1'], other.ctx)).toBe(EXIT.refused);
    expect(other.out()).toMatch(/FAIL\s+namespace\s+namespace is eip155:84532, not the expected eip155:1/);
    expect(await run(['bind', 'verify', path, '--namespace', 'nope'], harness().ctx)).toBe(EXIT.usage);
  });

  it('a CAIP-2 proof whose namespace was edited after signing fails the signature', async () => {
    const { value } = await makeProof();
    const edited = rewrite(value, (v) => void (v['request'].namespace = 'eip155:1'));
    const h = harness();
    expect(await run(['bind', 'verify', edited, '--json'], h.ctx)).toBe(EXIT.refused);
    const report = JSON.parse(h.out()) as { checks: { name: string; result: string }[] };
    expect(report.checks.find((c) => c.name === 'signature')?.result).toBe('fail');
    expect(report.checks.find((c) => c.name === 'canonical')?.result).toBe('fail');
  });

  it('status refuses a malformed or repeated --namespaces list, and --namespaces together with --chain-id', async () => {
    const key = `02${'11'.repeat(32)}`;
    for (const extra of [
      ['--namespaces', 'eip155:01'],
      ['--namespaces', 'eip155:1,eip155:1'],
      ['--namespaces', ''],
      ['--namespaces', 'eip155:1,eip155:2,eip155:3,eip155:4,eip155:5,eip155:6,eip155:7'],
      ['--namespaces', 'eip155', '--chain-id', '1'],
      ['--chain-id', 'x'],
    ]) {
      const h = harness();
      expect(await run(['bind', 'status', '--public-key', key, ...extra], h.ctx), extra.join(' ')).toBe(
        EXIT.usage,
      );
    }
  });
});

describe('bind sign', () => {
  it('shows a summary, signs after a yes, and writes a proof that the verifier accepts', async () => {
    const request = await makeRequest();
    const path = fresh('proof.json');
    const h = harness({ answer: true });
    expect(await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', path], h.ctx)).toBe(EXIT.ok);
    expect(h.asked).toHaveLength(1);
    const summary = h.out();
    for (const expected of [
      agent.address,
      ACCOUNT,
      'testnet',
      '12801,0',
      'eip155',
      'ethereum-personal-sign',
      'sha256',
      'permanent consent',
    ])
      expect(summary).toContain(expected);
    const proof = JSON.parse(readFileSync(path, 'utf8')) as { sha256: string; address: string };
    expect(summary).toContain(proof.sha256);
    expect(proof.address).toBe(agent.address);

    const verify = harness();
    expect(await run(['bind', 'verify', path, '--account', ACCOUNT], verify.ctx)).toBe(EXIT.ok);
    expect(verify.out()).toContain('result: PASS');
    expect(verify.out()).not.toContain('FAIL');
  });

  it('signs without asking when --yes is given', async () => {
    const h = harness({ answer: false });
    const request = await makeRequest();
    expect(
      await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', fresh('p.json'), '--yes'], h.ctx),
    ).toBe(EXIT.ok);
    expect(h.asked).toHaveLength(0);
  });

  it('writes nothing and exits 1 when the answer is no', async () => {
    const request = await makeRequest();
    const path = fresh('p.json');
    const h = harness({ answer: false });
    expect(await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', path], h.ctx)).toBe(
      EXIT.refused,
    );
    expect(existsSync(path)).toBe(false);
  });

  it('refuses to go on without a way to ask and without --yes, and writes nothing', async () => {
    const request = await makeRequest();
    const path = fresh('p.json');
    const h = harness();
    expect(await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', path], h.ctx)).toBe(
      EXIT.usage,
    );
    expect(h.err()).toContain('--yes');
    expect(existsSync(path)).toBe(false);
  });

  it('reads the key from AA_AGENT_KEY_FILE when no flag is given', async () => {
    const request = await makeRequest();
    const path = fresh('p.json');
    const h = harness({ env: { AA_AGENT_KEY_FILE: keyFile() } });
    expect(await run(['bind', 'sign', request, '--out', path, '--yes'], h.ctx)).toBe(EXIT.ok);
    expect((JSON.parse(readFileSync(path, 'utf8')) as { address: string }).address).toBe(agent.address);
  });

  it('is deterministic: the same request and key give the same proof file', async () => {
    const request = await makeRequest();
    const a = fresh('a.json');
    const b = fresh('b.json');
    await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', a, '--yes'], harness().ctx);
    await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', b, '--yes'], harness().ctx);
    expect(readFileSync(a, 'utf8')).toBe(readFileSync(b, 'utf8'));
  });

  it('refuses when the request names another account than --expect-account', async () => {
    const request = await makeRequest();
    const path = fresh('p.json');
    const h = harness();
    expect(
      await run(
        [
          'bind',
          'sign',
          request,
          '--key-file',
          keyFile(),
          '--out',
          path,
          '--yes',
          '--expect-account',
          OTHER_ACCOUNT,
        ],
        h.ctx,
      ),
    ).toBe(EXIT.usage);
    expect(h.err()).toContain('not the expected account');
    expect(existsSync(path)).toBe(false);
    const ok = harness();
    expect(
      await run(
        [
          'bind',
          'sign',
          request,
          '--key-file',
          keyFile(),
          '--out',
          path,
          '--yes',
          '--expect-account',
          ACCOUNT,
        ],
        ok.ctx,
      ),
    ).toBe(EXIT.ok);
  });

  it('never overwrites an existing proof file', async () => {
    const request = await makeRequest();
    const existing = put('already.json', 'keep me');
    expect(
      await run(
        ['bind', 'sign', request, '--key-file', keyFile(), '--out', existing, '--yes'],
        harness().ctx,
      ),
    ).toBe(EXIT.usage);
    expect(readFileSync(existing, 'utf8')).toBe('keep me');
  });

  describe('refuses raw bytes and keys on the command line, without echoing them', () => {
    const hexKey = KEY.slice(2);
    it.each([
      ['raw hex in place of a request file', ['bind', 'sign', '0xdeadbeefcafebabe', '--yes']],
      [
        'raw hex bytes in place of a request file, long',
        ['bind', 'sign', `0x${'ab'.repeat(40)}`, '--out', 'x', '--yes'],
      ],
      ['a key as the --key-file value', ['bind', 'sign', 'r.json', '--key-file', KEY, '--out', 'x', '--yes']],
      [
        'a key without the prefix as the --key-file value',
        ['bind', 'sign', 'r.json', '--key-file', hexKey, '--out', 'x'],
      ],
      ['a --key flag', ['bind', 'sign', 'r.json', '--key', KEY, '--out', 'x', '--yes']],
      ['a --key=value flag', ['bind', 'sign', 'r.json', `--key=${KEY}`, '--out', 'x', '--yes']],
      [
        'a --message flag with hex',
        ['bind', 'sign', 'r.json', '--message', `0x${'cd'.repeat(32)}`, '--out', 'x', '--yes'],
      ],
      ['a key as a positional argument', ['bind', 'sign', KEY, '--out', 'x', '--yes']],
    ])('%s', async (_name, args) => {
      const h = harness();
      expect(await run(args, h.ctx)).toBe(EXIT.usage);
      expect(h.all()).not.toContain(hexKey);
      expect(h.all()).not.toContain('cdcdcdcd');
      expect(h.all()).not.toContain('deadbeef');
    });

    it('refuses a short key-shaped path too, where it would otherwise try to open it', async () => {
      const request = await makeRequest();
      const h = harness();
      expect(
        await run(
          ['bind', 'sign', request, '--key-file', `0x${'01'.repeat(20)}`, '--out', fresh('p'), '--yes'],
          h.ctx,
        ),
      ).toBe(EXIT.usage);
      expect(h.err()).toContain('looks like a key');
    });
  });

  describe('refuses unsafe requests', () => {
    const base = JSON.parse(
      JSON.stringify({
        v: 1,
        concordiumAccount: ACCOUNT,
        genesisHash: GENESIS,
        keyRegistry: { index: '12801', subindex: '0' },
        namespace: 'eip155',
        scheme: 'ethereum-personal-sign',
        label: 'x',
        createdAt: '2026-12-02T09:00:00Z',
      }),
    ) as Record<string, any>;
    const attempt = async (request: unknown, extra: string[] = []) => {
      const h = harness();
      const path = fresh('p.json');
      const file = put('req.json', request);
      const code = await run(
        ['bind', 'sign', file, '--key-file', keyFile(), '--out', path, '--yes', ...extra],
        h.ctx,
      );
      return { code, err: h.err(), all: h.all(), written: existsSync(path) };
    };

    it.each([
      [
        'an untrusted key registry',
        { ...base, keyRegistry: { index: '99999', subindex: '0' } },
        'not the trusted testnet registry',
      ],
      [
        'the agent registry in place of the key registry',
        { ...base, keyRegistry: { index: '12802', subindex: '0' } },
        'not the trusted testnet registry',
      ],
      [
        'another chain (a different genesis hash)',
        { ...base, genesisHash: 'ab'.repeat(32) },
        'not for testnet',
      ],
      [
        'a registry index that wraps at 2^64',
        { ...base, keyRegistry: { index: '18446744073709551616', subindex: '0' } },
        '64 bits',
      ],
      ['a wrong scheme', { ...base, scheme: 'raw' }, 'scheme'],
      ['a wrong namespace', { ...base, namespace: 'eip155:1' }, 'namespace'],
      ['an extra field carrying bytes to sign', { ...base, message: '0xdeadbeef' }, 'unexpected field'],
      [
        'a missing field',
        Object.fromEntries(Object.entries(base).filter(([k]) => k !== 'genesisHash')),
        'missing',
      ],
      ['an invalid account', { ...base, concordiumAccount: 'nope' }, 'valid Concordium account'],
      ['a label with an escape sequence', { ...base, label: 'a\u001b[31mred' }, 'plain characters'],
      ['a label with a right-to-left override', { ...base, label: 'abc‮def' }, 'plain characters'],
      ['a time that does not exist', { ...base, createdAt: '2026-02-31T25:00:00Z' }, 'real UTC time'],
      ['a JSON array', [base], 'JSON object'],
    ])('%s', async (_name, request, message) => {
      const result = await attempt(request);
      expect(result.code).toBe(EXIT.usage);
      expect(result.err).toContain(message);
      expect(result.written).toBe(false);
      expect(result.all).not.toContain(KEY.slice(2));
    });

    it('refuses a request for a network that is not the one asked for', async () => {
      const result = await attempt(base, ['--network', 'mainnet']);
      expect(result.code).toBe(EXIT.usage);
      expect(result.err).toContain('mainnet');
      const unknown = await attempt(base, ['--network', 'nonet']);
      expect(unknown.code).toBe(EXIT.usage);
      expect(unknown.err).toContain('unknown network');
      expect(unknown.err).not.toContain('nonet');
    });
  });

  describe('refuses unsafe files, with clear errors and exit 2', () => {
    it('a missing request, a directory, malformed JSON and an oversized request', async () => {
      const key = keyFile();
      for (const request of [
        join(dir, 'does-not-exist.json'),
        dir,
        put('bad.json', '{not json'),
        put('big.json', ' '.repeat(LIMITS.bindingFileBytes + 1)),
      ]) {
        const h = harness();
        expect(
          await run(['bind', 'sign', request, '--key-file', key, '--out', fresh('p'), '--yes'], h.ctx),
        ).toBe(EXIT.usage);
        expect(h.err().length).toBeGreaterThan(0);
      }
    });

    it('a key file that is missing, a directory, oversized, or not a key; and no key file at all', async () => {
      const request = await makeRequest();
      const cases: [string | undefined, string][] = [
        [join(dir, 'no-key'), 'cannot be read'],
        [dir, 'cannot be read'],
        [put('big-key', `0x${'01'.repeat(32)}${' '.repeat(LIMITS.keyFileBytes)}`), 'cannot be read'],
        [put('junk-key', 'this is not a key'), 'must contain one 0x-prefixed 32-byte hex key'],
        [put('zero-key', `0x${'00'.repeat(32)}`), 'valid secp256k1 key'],
        [undefined, 'AA_AGENT_KEY_FILE'],
      ];
      for (const [file, message] of cases) {
        const h = harness();
        const args = [
          'bind',
          'sign',
          request,
          '--out',
          fresh('p'),
          '--yes',
          ...(file === undefined ? [] : ['--key-file', file]),
        ];
        expect(await run(args, h.ctx), String(message)).toBe(EXIT.usage);
        expect(h.err()).toContain(message);
        // the content of a key file is never echoed, whatever it holds
        expect(h.all()).not.toContain('this is not a key');
      }
    });
  });

  it('never prints the key: not in the summary, the confirmation, the proof, or any error', async () => {
    const request = await makeRequest();
    const path = fresh('p.json');
    const h = harness({ answer: true });
    await run(['bind', 'sign', request, '--key-file', keyFile(), '--out', path], h.ctx);
    const hexKey = KEY.slice(2);
    expect(h.all()).not.toContain(hexKey);
    expect(h.asked.join('')).not.toContain(hexKey);
    expect(readFileSync(path, 'utf8')).not.toContain(hexKey);
    // the key file holds a key that is not valid hex of the right length: even the error must not repeat it
    const junk = put('junk', `0x${'zz'.repeat(32)}`);
    const bad = harness();
    await run(['bind', 'sign', request, '--key-file', junk, '--out', fresh('p'), '--yes'], bad.ctx);
    expect(bad.all()).not.toContain('zzzz');
  });
});

describe('bind verify', () => {
  it('passes a good proof, and names every check', async () => {
    const { path } = await makeProof();
    const h = harness();
    expect(await run(['bind', 'verify', path], h.ctx)).toBe(EXIT.ok);
    for (const name of [
      'format',
      'network',
      'registry',
      'namespace',
      'scheme',
      'account',
      'canonical',
      'sha256',
      'signature',
      'address',
    ])
      expect(h.out()).toContain(name);
    expect(h.out()).toContain('result: PASS');
  });

  it('checks the expected account when one is given', async () => {
    const { path } = await makeProof();
    expect(await run(['bind', 'verify', path, '--account', ACCOUNT], harness().ctx)).toBe(EXIT.ok);
    const h = harness();
    expect(await run(['bind', 'verify', path, '--account', OTHER_ACCOUNT], h.ctx)).toBe(EXIT.refused);
    expect(h.out()).toMatch(/FAIL\s+account/);
    expect(await run(['bind', 'verify', path, '--account', 'nope'], harness().ctx)).toBe(EXIT.usage);
  });

  describe('fails, with the check named, when a field has been tampered with', () => {
    const cases: [string, (v: Record<string, any>) => void, string[]][] = [
      [
        'the account',
        (v) => void (v['request'].concordiumAccount = OTHER_ACCOUNT),
        ['canonical', 'sha256', 'signature'],
      ],
      [
        'the genesis hash (another chain)',
        (v) => void (v['request'].genesisHash = 'ab'.repeat(32)),
        ['network', 'canonical', 'sha256', 'signature'],
      ],
      [
        'the registry',
        (v) => void (v['request'].keyRegistry.index = '12802'),
        ['registry', 'canonical', 'sha256', 'signature'],
      ],
      [
        'the public key',
        (v) => void (v['publicKey'] = privateKeyToAccount(`0x${'02'.repeat(32)}`).publicKey.slice(2)),
        ['canonical', 'sha256', 'signature', 'address'],
      ],
      ['the signature', (v) => void (v['signature'] = `0x${'ab'}${v['signature'].slice(4)}`), ['signature']],
      [
        'the address',
        (v) => void (v['address'] = privateKeyToAccount(`0x${'02'.repeat(32)}`).address),
        ['address'],
      ],
      [
        'the canonical bytes',
        (v) => void (v['canonicalHex'] = `${v['canonicalHex'].slice(0, 90)}00${v['canonicalHex'].slice(92)}`),
        ['canonical'],
      ],
      ['the sha256', (v) => void (v['sha256'] = '00'.repeat(32)), ['sha256']],
    ];
    it.each(cases)('%s', async (_name, change, failing) => {
      const { value } = await makeProof();
      const h = harness();
      expect(await run(['bind', 'verify', rewrite(value, change), '--json'], h.ctx)).toBe(EXIT.refused);
      const report = JSON.parse(h.out()) as { ok: boolean; checks: { name: string; result: string }[] };
      expect(report.ok).toBe(false);
      for (const name of failing)
        expect(report.checks.find((c) => c.name === name)?.result, name).toBe('fail');
    });
  });

  it('is not disturbed by a change of the label or the time, which are not signed', async () => {
    const { value } = await makeProof();
    const edited = rewrite(value, (v) => {
      v['request'].label = 'a different label';
      v['request'].createdAt = '2030-05-05T05:05:05Z';
    });
    expect(await run(['bind', 'verify', edited], harness().ctx)).toBe(EXIT.ok);
  });

  it('fails on a proof for another network or another registry, and refuses an unknown or untrusted network name', async () => {
    const { path } = await makeProof();
    expect(await run(['bind', 'verify', path, '--network', 'mainnet'], harness().ctx)).toBe(EXIT.usage);
    expect(await run(['bind', 'verify', path, '--network', 'devnet'], harness().ctx)).toBe(EXIT.usage);
  });

  it('fails as a format error for a file that is not a proof, and exits 2 for unreadable input', async () => {
    const h = harness();
    expect(await run(['bind', 'verify', put('x.json', { hello: 'world' })], h.ctx)).toBe(EXIT.refused);
    expect(h.out()).toMatch(/FAIL\s+format/);
    for (const bad of [
      put('bad.json', 'not json'),
      dir,
      join(dir, 'missing.json'),
      put('big.json', ' '.repeat(LIMITS.bindingFileBytes + 1)),
    ])
      expect(await run(['bind', 'verify', bad], harness().ctx)).toBe(EXIT.usage);
    expect(await run(['bind', 'verify'], harness().ctx)).toBe(EXIT.usage);
  });

  it('does not touch the chain unless asked to', async () => {
    const { path } = await makeProof();
    // an empty recorded reader fails every read: the command must pass without making any
    expect(await run(['bind', 'verify', path], harness({ reader: new RecordedChainReader([]) }).ctx)).toBe(
      EXIT.ok,
    );
  });

  it('with --chain, reports a registry that cannot be read as a failed check', async () => {
    const { path } = await makeProof();
    const h = harness({ reader: new RecordedChainReader([]) });
    expect(await run(['bind', 'verify', path, '--chain'], h.ctx)).toBe(EXIT.refused);
    expect(h.out()).toMatch(/FAIL\s+chain/);
  });
});

// RECORDED from the live Concordium testnet by scripts/record-bind.ts: reads of the M0c key (bound and Active under
// the account that signed it, with no agent linked) and of the public test key 0x01 (not bound).
describe('bind verify --chain and bind status, replaying recorded testnet reads', () => {
  const recorded = (name: string): RecordedChainReader =>
    new RecordedChainReader(
      (JSON.parse(readFileSync(join(FIXTURES, `${name}.calls.json`), 'utf8')) as { calls: RecordedCall[] })
        .calls,
    );
  const output = (name: string): string => readFileSync(join(FIXTURES, `${name}.output.txt`), 'utf8');
  const acceptedProof = join(FIXTURES, 'accepted-proof.json');

  it('verify --chain shows the key bound and Active under the named account', async () => {
    const h = harness({ reader: recorded('accepted-verify-chain') });
    expect(await run(['bind', 'verify', acceptedProof, '--chain'], h.ctx)).toBe(EXIT.ok);
    expect(h.out()).toBe(output('accepted-verify-chain'));
    expect(h.out()).toMatch(
      /PASS\s+chain\.binding\s+under eip155 the key is bound and Active under the named account/,
    );
    expect(h.out()).toMatch(/PASS\s+chain\.genesis/);
  });

  it('status reports every namespace it checked, the binding in each, and the verdict', async () => {
    const h = harness({ reader: recorded('accepted-status') });
    expect(await run(['bind', 'status', '--proof', acceptedProof], h.ctx)).toBe(EXIT.ok);
    expect(h.out()).toBe(output('accepted-status'));
    expect(h.out()).toContain('checked      2 namespaces, most specific first');
    expect(h.out()).toMatch(/eip155:84532\s+not bound; no agent linked/);
    expect(h.out()).toMatch(new RegExp(`eip155\\s+Active, owned by ${ACCOUNT}; no agent linked`));
    expect(h.out()).toContain('selected     none');
    expect(h.out()).toContain('key_bound_no_active_agent');
  });

  it('status with --json lists the namespaces and one match for each, in order', async () => {
    const h = harness({ reader: recorded('accepted-status') });
    expect(await run(['bind', 'status', '--proof', acceptedProof, '--json'], h.ctx)).toBe(EXIT.ok);
    const json = JSON.parse(h.out()) as {
      namespaces: string[];
      matches: { namespace: string; keyOwner: string | null }[];
    };
    expect(json.namespaces).toEqual(['eip155:84532', 'eip155']);
    expect(json.matches.map((m) => m.namespace)).toEqual(['eip155:84532', 'eip155']);
    expect(json.matches.map((m) => m.keyOwner)).toEqual([null, ACCOUNT]);
  });

  it('status from a public key, in either form, gives the same answer as from the proof', async () => {
    const uncompressed = (JSON.parse(readFileSync(acceptedProof, 'utf8')) as { publicKey: string }).publicKey;
    const compressed = `02${uncompressed.slice(2, 66)}`;
    for (const key of [uncompressed, `0x${uncompressed}`, compressed]) {
      const h = harness({ reader: recorded('accepted-status') });
      expect(await run(['bind', 'status', '--public-key', key, '--json'], h.ctx)).toBe(EXIT.ok);
      const json = JSON.parse(h.out()) as {
        matches: { namespace: string; keyOwner: string | null; keyStatus: string | null }[];
        verdict: { reason: string };
      };
      const bare = json.matches.find((m) => m.namespace === 'eip155');
      expect(bare).toMatchObject({ keyOwner: ACCOUNT, keyStatus: 'Active' });
      expect(json.verdict.reason).toBe('key_bound_no_active_agent');
    }
  });

  it('status from a key file shows an unbound key, and never prints the key', async () => {
    const h = harness({ reader: recorded('key-0x01-status') });
    expect(await run(['bind', 'status', '--key-file', keyFile()], h.ctx)).toBe(EXIT.ok);
    expect(h.out()).toBe(output('key-0x01-status'));
    expect(h.out()).toContain('not bound');
    expect(h.all()).not.toContain(KEY.slice(2));
  });

  it('status reports a registry that cannot be read as a failure, not a guess', async () => {
    const h = harness({ reader: new RecordedChainReader([]) });
    expect(await run(['bind', 'status', '--proof', acceptedProof], h.ctx)).toBe(EXIT.refused);
    expect(h.err()).toContain('could not be read');
  });
});

// The wording of every state, from the recorded cases the resolver is tested against.
describe('bind status, from the resolver recorded cases', () => {
  const keyOf = (calls: RecordedCall[]): string => {
    const call = calls.find(
      (c) => c.method === 'encodeParameter' && (c.args as { entrypoint: string }).entrypoint === 'ownerOfKey',
    )!;
    const bytes = (call.args as { json: { external_key: { public_key: number[] } } }).json.external_key
      .public_key;
    return Buffer.from(bytes).toString('hex');
  };
  const status = async (name: string, extra: string[] = []) => {
    const recorded = loadRecordedCase(name);
    const h = harness({ reader: new RecordedChainReader(recorded.calls) });
    // the recorded cases hold reads under the legacy bare namespace only
    const code = await run(
      ['bind', 'status', '--public-key', keyOf(recorded.calls), '--namespaces', 'eip155', '--json', ...extra],
      h.ctx,
    );
    return { code, json: JSON.parse(h.out()) as Record<string, any>, text: h };
  };

  it('accountable: the key and the agent are Active and have the same owner', async () => {
    const { code, json } = await status('accountable');
    expect(code).toBe(EXIT.ok);
    expect(json['verdict']).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(json['context']).toBeNull();
  });

  it('a key that is not bound', async () => {
    const { json } = await status('key-not-bound');
    expect(json['matches']).toEqual([
      {
        namespace: 'eip155',
        keyOwner: null,
        keyStatus: null,
        agentOwner: null,
        agentStatus: null,
        tokenId: null,
      },
    ]);
    expect(json['selected']).toBeNull();
    expect(json['verdict'].reason).toBe('key_not_bound');
  });

  it('a revoked key', async () => {
    const { json } = await status('key-revoked');
    expect(json['matches'][0].keyStatus).toBe('Revoked');
    expect(json['verdict'].reason).toBe('key_revoked');
  });

  it('a revoked agent is no longer linked to its key, so without its token there is nothing to explain', async () => {
    // Observed on testnet: the registry's lookup by external reference does not return a revoked agent.
    const { json } = await status('agent-revoked');
    expect(json['verdict'].reason).toBe('key_bound_no_active_agent');
    expect(json['matches'][0].tokenId).toBeNull();
    expect(json['context']).toBeNull();
  });

  // the recorded cases were resolved with a pin on this owner, which --expect-owner states
  const PINNED_OWNER = '3GyWep4iEu785M2RJGFNMDjpmdeQPepCHRhsUrJGEE5tv1pQqV';
  it.each([
    ['context-revoked', '5406000000000000', 'revoked'],
    ['context-transferred', '5506000000000000', 'transferred'],
    ['context-unlinked', '5306000000000000', 'unlinked'],
  ])(
    'with the prior token and the expected owner, a refusal is explained as %s',
    async (name, token, classification) => {
      const { json, text } = await status(name, ['--prior-token', token, '--expect-owner', PINNED_OWNER]);
      expect(json['context']).toMatchObject({ token, classification });
      expect(text.err()).toBe('');
    },
  );

  it('without the expected owner, "transferred" and "unlinked" cannot be told apart, and the output says what it used', async () => {
    const { json } = await status('context-unlinked', ['--prior-token', '5306000000000000']);
    expect(json['context'].classification).toBe('transferred');
  });

  it('prints the context in words', async () => {
    const recorded = loadRecordedCase('context-revoked');
    const h = harness({ reader: new RecordedChainReader(recorded.calls) });
    await run(
      [
        'bind',
        'status',
        '--public-key',
        keyOf(recorded.calls),
        '--namespaces',
        'eip155',
        '--prior-token',
        '5406000000000000',
      ],
      h.ctx,
    );
    expect(h.out()).toMatch(/context\s+token 5406000000000000 was revoked/);
  });
});

describe('bind status: unsafe input', () => {
  it('refuses an EVM address, explaining that the registry is keyed by public key, and reads nothing', async () => {
    for (const args of [
      ['bind', 'status', agent.address],
      ['bind', 'status', '--public-key', agent.address],
      ['bind', 'status', '--public-key', agent.address.slice(2)],
    ]) {
      const h = harness();
      expect(await run(args, h.ctx)).toBe(EXIT.usage);
      expect(h.err()).toContain('public key');
      expect(h.err()).not.toContain(agent.address);
    }
  });

  it.each([
    ['no key source', ['bind', 'status']],
    ['two key sources', ['bind', 'status', '--public-key', `02${'11'.repeat(32)}`, '--proof', 'x.json']],
    ['a malformed public key', ['bind', 'status', '--public-key', 'zz']],
    ['a public key of the wrong length', ['bind', 'status', '--public-key', `02${'11'.repeat(31)}`]],
    ['a bad prior token', ['bind', 'status', '--public-key', `02${'11'.repeat(32)}`, '--prior-token', 'xyz']],
    ['an unknown network', ['bind', 'status', '--public-key', `02${'11'.repeat(32)}`, '--network', 'devnet']],
    ['a proof file that is not a proof', ['bind', 'status', '--proof', 'PLACEHOLDER']],
  ])('refuses %s with exit 2', async (_name, args) => {
    const h = harness();
    const resolved = args.map((a) => (a === 'PLACEHOLDER' ? put('nope.json', { a: 1 }) : a));
    expect(await run(resolved, h.ctx)).toBe(EXIT.usage);
  });
});

describe('the existing commands still work with the extended context', () => {
  it('writes files without exclusivity by default', async () => {
    const path = fresh('overwrite');
    const ctx = nodeContext();
    await ctx.writeText(path, 'one');
    await ctx.writeText(path, 'two');
    expect(readFileSync(path, 'utf8')).toBe('two');
    await expect(ctx.writeText(path, 'three', { exclusive: true })).rejects.toThrow();
    expect(readFileSync(path, 'utf8')).toBe('two');
  });
});
