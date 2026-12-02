import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT, run, type CliContext } from '../src/index.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';

let dir: string;
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'allegedly-cli-mandate-'))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function harness(now = new Date('2026-12-03T12:00:00Z')) {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    env: {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: async (p) => readFileSync(p, 'utf8'),
    writeText: async (p, t) => writeFileSync(p, t),
    now: () => now,
    // these commands never read the chain: a reader that answers nothing makes any attempt fail loudly
    makeReader: () => new RecordedChainReader([]),
  };
  return { ctx, out: () => out.join(''), err: () => err.join('') };
}

const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const OTHER = '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const SELLER = '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f';
const EXP = '1796250000';
const BUILD = [
  'mandate',
  'build',
  '--owner',
  OWNER,
  '--net',
  'eip155:84532',
  '--asset',
  USDC,
  '--max',
  '20000',
  '--payee',
  SELLER,
  '--exp',
  EXP,
];
const VALUE = `v=1;owner=${OWNER};net=eip155:84532;asset=${USDC};max=20000;payees=${SELLER};exp=${EXP}`;
const PAYMENT = ['--network', 'eip155:84532', '--asset', USDC, '--pay-to', SELLER, '--amount', '10000'];
const AT = ['--at', '1796162333'];

describe('allegedly mandate build', () => {
  it('prints the value in the one order of the grammar', async () => {
    const h = harness();
    expect(await run(BUILD, h.ctx)).toBe(EXIT.ok);
    expect(h.out()).toBe(`${VALUE}\n`);
  });

  it('prints sizes and the parsed fields with --json', async () => {
    const h = harness();
    expect(await run([...BUILD, '--json'], h.ctx)).toBe(EXIT.ok);
    const json = JSON.parse(h.out()) as {
      key: string;
      value: string;
      keyAndValueBytes: number;
      parsed: { max: string };
    };
    expect(json.key).toBe('aa/mandate');
    expect(json.value).toBe(VALUE);
    expect(json.keyAndValueBytes).toBe('aa/mandate'.length + VALUE.length);
    expect(json.parsed.max).toBe('20000');
  });

  it('takes several --payee, and only the fields given', async () => {
    const h = harness();
    expect(
      await run(
        [
          'mandate',
          'build',
          '--owner',
          OWNER,
          '--net',
          'eip155:84532',
          '--exp',
          EXP,
          '--payee',
          SELLER,
          '--payee',
          `0x${'1'.repeat(40)}`,
        ],
        h.ctx,
      ),
    ).toBe(EXIT.ok);
    expect(h.out()).toBe(
      `v=1;owner=${OWNER};net=eip155:84532;payees=${SELLER}|0x${'1'.repeat(40)};exp=${EXP}\n`,
    );
  });

  it.each([
    ['no fields', ['mandate', 'build']],
    ['no limit field', ['mandate', 'build', '--owner', OWNER, '--net', 'eip155:84532', '--exp', EXP]],
    [
      'a bad owner',
      ['mandate', 'build', '--owner', 'nope', '--net', 'eip155:84532', '--exp', EXP, '--max', '1'],
    ],
    [
      'a bad network',
      ['mandate', 'build', '--owner', OWNER, '--net', 'solana:1', '--exp', EXP, '--max', '1'],
    ],
    [
      'a bad expiry',
      ['mandate', 'build', '--owner', OWNER, '--net', 'eip155:84532', '--exp', '0', '--max', '1'],
    ],
    [
      'a negative max',
      ['mandate', 'build', '--owner', OWNER, '--net', 'eip155:84532', '--exp', EXP, '--max', '-1'],
    ],
    ['a payee that is not an address', [...BUILD, '--payee', '0x12']],
    ['a repeated payee', [...BUILD, '--payee', SELLER]],
    ['an unknown option', [...BUILD, '--colour', 'red']],
    ['an extra word', [...BUILD, 'extra']],
  ])('refuses %s with exit 2 and builds nothing', async (_name, args) => {
    const h = harness();
    expect(await run(args, h.ctx)).toBe(EXIT.usage);
    expect(h.out()).toBe('');
    expect(h.err().length).toBeGreaterThan(0);
  });

  it('refuses a value that would not fit the registry limit, naming it', async () => {
    const h = harness();
    const payees = Array.from({ length: 8 }, (_v, i) => [
      '--payee',
      `0x${(i + 1).toString(16).padStart(40, '0')}`,
    ]).flat();
    expect(await run([...BUILD.slice(0, -2), '--exp', EXP, ...payees], h.ctx)).toBe(EXIT.usage);
    expect(h.err()).toContain('longer than 476');
  });
});

describe('allegedly mandate check', () => {
  it('accepts a payment inside the mandate (exit 0), and says what it saw', async () => {
    const h = harness();
    expect(
      await run(['mandate', 'check', '--mandate', VALUE, '--owner', OWNER, ...AT, ...PAYMENT], h.ctx),
    ).toBe(EXIT.ok);
    expect(h.out()).toContain('status       valid');
    expect(h.out()).toContain('verdict      accept');
  });

  it.each([
    ['max', ['--network', 'eip155:84532', '--asset', USDC, '--pay-to', SELLER, '--amount', '20001']],
    [
      'payee',
      ['--network', 'eip155:84532', '--asset', USDC, '--pay-to', `0x${'2'.repeat(40)}`, '--amount', '1'],
    ],
    [
      'asset',
      ['--network', 'eip155:84532', '--asset', `0x${'3'.repeat(40)}`, '--pay-to', SELLER, '--amount', '1'],
    ],
    ['network', ['--network', 'eip155:1', '--asset', USDC, '--pay-to', SELLER, '--amount', '1']],
  ])('refuses a payment that breaks %s (exit 1), naming the field', async (field, payment) => {
    const h = harness();
    expect(
      await run(['mandate', 'check', '--mandate', VALUE, '--owner', OWNER, ...AT, ...payment], h.ctx),
    ).toBe(EXIT.refused);
    expect(h.out()).toContain(`refuse mandate_violation:${field}`);
  });

  it('judges expiry by --at, not by the local clock', async () => {
    const early = harness(new Date('2040-01-01T00:00:00Z')); // a local clock long after exp
    expect(
      await run(
        ['mandate', 'check', '--mandate', VALUE, '--owner', OWNER, '--at', '1796162333', ...PAYMENT],
        early.ctx,
      ),
    ).toBe(EXIT.ok);
    const late = harness(new Date('2020-01-01T00:00:00Z')); // a local clock long before exp
    expect(
      await run(
        ['mandate', 'check', '--mandate', VALUE, '--owner', OWNER, '--at', EXP, ...PAYMENT],
        late.ctx,
      ),
    ).toBe(EXIT.refused);
    expect(late.out()).toContain('status       expired');
    expect(late.out()).toContain('refuse mandate_violation:expired');
  });

  it('says it used the local clock when --at is not given', async () => {
    const h = harness();
    await run(['mandate', 'check', '--mandate', VALUE, '--owner', OWNER], h.ctx);
    expect(h.out()).toContain('--at not given');
  });

  it('a mandate that names another owner is stale: accepted under enforce, refused under require, never enforced', async () => {
    const enforce = harness();
    expect(
      await run(
        [
          'mandate',
          'check',
          '--mandate',
          VALUE,
          '--owner',
          OTHER,
          ...AT,
          '--network',
          'eip155:84532',
          '--asset',
          USDC,
          '--pay-to',
          SELLER,
          '--amount',
          '999999999',
        ],
        enforce.ctx,
      ),
    ).toBe(EXIT.ok);
    expect(enforce.out()).toContain('status       stale');
    const require = harness();
    expect(
      await run(
        ['mandate', 'check', '--mandate', VALUE, '--owner', OTHER, ...AT, '--policy', 'require'],
        require.ctx,
      ),
    ).toBe(EXIT.refused);
    expect(require.out()).toContain('refuse mandate_required');
  });

  it('absent: an empty value is accepted under enforce and refused under require', async () => {
    const enforce = harness();
    expect(await run(['mandate', 'check', '--mandate', '', '--owner', OWNER, ...AT], enforce.ctx)).toBe(
      EXIT.ok,
    );
    expect(enforce.out()).toContain('status       absent');
    const require = harness();
    expect(
      await run(
        ['mandate', 'check', '--mandate', '', '--owner', OWNER, ...AT, '--policy', 'require'],
        require.ctx,
      ),
    ).toBe(EXIT.refused);
  });

  it('malformed is refused whatever the policy', async () => {
    const h = harness();
    expect(await run(['mandate', 'check', '--mandate', 'v=1;oops', '--owner', OWNER, ...AT], h.ctx)).toBe(
      EXIT.refused,
    );
    expect(h.out()).toContain('refuse mandate_violation:malformed');
  });

  it('reads the value from a file, ignoring one trailing newline', async () => {
    const path = join(dir, 'mandate.txt');
    writeFileSync(path, `${VALUE}\n`);
    const h = harness();
    expect(
      await run(['mandate', 'check', '--mandate-file', path, '--owner', OWNER, ...AT, ...PAYMENT], h.ctx),
    ).toBe(EXIT.ok);
    expect(h.out()).toContain('status       valid');
  });

  it('prints JSON with --json', async () => {
    const h = harness();
    await run(['mandate', 'check', '--mandate', VALUE, '--owner', OWNER, ...AT, ...PAYMENT, '--json'], h.ctx);
    const json = JSON.parse(h.out()) as { mandate: { status: string }; verdict: { decision: string } };
    expect(json.mandate.status).toBe('valid');
    expect(json.verdict.decision).toBe('accept');
  });

  it.each([
    ['both --mandate and --mandate-file', ['mandate', 'check', '--mandate', VALUE, '--mandate-file', 'x']],
    ['neither', ['mandate', 'check']],
    ['a policy that is not enforce or require', ['mandate', 'check', '--mandate', VALUE, '--policy', 'off']],
    [
      'only some of the payment fields',
      ['mandate', 'check', '--mandate', VALUE, '--network', 'eip155:84532'],
    ],
    [
      'an amount that is not an integer',
      [
        'mandate',
        'check',
        '--mandate',
        VALUE,
        ...AT,
        '--network',
        'eip155:84532',
        '--asset',
        USDC,
        '--pay-to',
        SELLER,
        '--amount',
        '1.5',
      ],
    ],
    ['an --at that is not a unix time', ['mandate', 'check', '--mandate', VALUE, '--at', 'soon']],
    ['an unknown subcommand', ['mandate', 'frobnicate']],
  ])('exit 2 for %s', async (_name, args) => {
    const h = harness();
    expect(await run(args, h.ctx)).toBe(EXIT.usage);
  });

  it('never reads the chain', async () => {
    const h = harness();
    let asked = false;
    h.ctx.makeReader = () => {
      asked = true;
      return new RecordedChainReader([]);
    };
    await run(['mandate', 'check', '--mandate', VALUE, '--owner', OWNER, ...AT, ...PAYMENT], h.ctx);
    await run(BUILD, h.ctx);
    expect(asked).toBe(false);
  });
});
