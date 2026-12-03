import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { formatAnchor, type ChainReader } from '@allegedly-autonomous/core';
import { EXIT, run, type CliContext } from '../src/index.js';
import { loadAttestationFixture } from '../../core/test/support/attestation-world.js';
import { ChainReadError } from '../../core/src/chain/pacer.js';

// `allegedly attest check` against the RECORDED real presentation, with a reader that answers the registry reads and the node's
// attestation answers from that recording. `attest build` needs the owner's seed and identity, which are never in a test: its
// argument handling is tested here, and it was run for real in the live checks of the pass.
const fx = loadAttestationFixture();
const TOKEN = fx.token;
// made at load, because the argument tables below are built before any hook runs
const dir = mkdtempSync(join(tmpdir(), 'allegedly-cli-attest-'));
const file = join(dir, 'presentation.json');
writeFileSync(file, JSON.stringify(fx.presentation));
const tampered = join(dir, 'tampered.json');
const changed = JSON.parse(JSON.stringify(fx.presentation)) as { proof: { created: string } };
changed.proof.created = '2026-12-03T00:00:00.001Z';
writeFileSync(tampered, JSON.stringify(changed));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex');

/** The registry and node answers of the recording, for the agent token 6b06... owned by the fixture's owner. */
function fakeReader(
  anchor: string | null = formatAnchor(fx.presentationSha256),
  ownerOnChain = fx.owner,
): ChainReader {
  return {
    genesisHash: () => Promise.resolve('4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796'),
    finalizedBlock: () => Promise.resolve(fx.pinned),
    blockInfo: (hash) =>
      hash === fx.contextBlock.hash
        ? Promise.resolve(fx.contextBlock)
        : hash === fx.pinned.hash
          ? Promise.resolve(fx.pinned)
          : Promise.reject(new ChainReadError('block_unavailable', 'unknown block')),
    moduleRefAt: () => Promise.resolve('0'.repeat(64)),
    encodeParameter: (a) =>
      Promise.resolve(hexOf(JSON.stringify({ entrypoint: a.entrypoint, ...(a.json as object) }))),
    invoke: (a) => {
      if (a.entrypoint === 'agentOf') return Promise.resolve('01');
      const key = (JSON.parse(Buffer.from(a.parameterHex, 'hex').toString()) as { key: string }).key;
      return Promise.resolve(key === 'aa/attestation' && anchor !== null ? `01${hexOf(anchor)}` : '00');
    },
    decodeReturn: (a) => {
      if (a.entrypoint === 'agentOf')
        return Promise.resolve({
          Some: [
            {
              token_id: TOKEN,
              owner_account: ownerOnChain,
              status: { Active: [] },
              agent_wallet: { None: [] },
              external_reference: { None: [] },
              revocation_reason: { None: [] },
              revoked_at: { None: [] },
            },
          ],
        });
      if (a.returnHex === '00') return Promise.resolve({ None: [] });
      return Promise.resolve({
        Some: [(a.returnHex.slice(2).match(/../g) ?? []).map((b) => BigInt(parseInt(b, 16)))],
      });
    },
    accountByCredId: () => Promise.resolve(fx.account),
    cryptographicParameters: () => Promise.resolve(fx.parameters),
  };
}

function harness(reader: ChainReader = fakeReader()) {
  const out: string[] = [];
  const err: string[] = [];
  const written: Record<string, string> = {};
  const ctx: CliContext = {
    env: {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: async (p) => readFileSync(p, 'utf8'),
    writeText: async (p, t) => void (written[p] = t),
    now: () => new Date('2026-12-03T12:00:00Z'),
    makeReader: () => reader,
  };
  return { ctx, out: () => out.join(''), err: () => err.join(''), written };
}

const REQ = join(tmpdir(), 'unused');
const reqFile = (requirement: unknown): string => {
  const p = join(dir, `req-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(p, JSON.stringify(requirement));
  return p;
};

describe('allegedly attest check', () => {
  const check = (extra: string[] = [], reader?: ChainReader, target = file) => {
    const h = harness(reader);
    return run(
      ['attest', 'check', target, '--token', TOKEN, '--requirement-file', reqFile(fx.requirement), ...extra],
      h.ctx,
    ).then((code) => ({ code, out: h.out(), err: h.err() }));
  };

  it('says every check passed for the recorded presentation, and exits 0', async () => {
    const r = await check();
    expect(r.err).toBe('');
    expect(r.code).toBe(EXIT.ok);
    for (const name of [
      'hash',
      'proof',
      'status',
      'owner',
      'nonce',
      'context',
      'freshness',
      'statement:minAge',
    ])
      expect(r.out).toMatch(new RegExp(`${name}\\s+PASS`));
    expect(r.out).toContain('ATTESTATION   VALID');
    expect(r.out).toContain('(chain)');
  });

  it('prints the same as JSON', async () => {
    const h = harness();
    expect(
      await run(
        ['attest', 'check', file, '--token', TOKEN, '--requirement-file', reqFile(fx.requirement), '--json'],
        h.ctx,
      ),
    ).toBe(EXIT.ok);
    const parsed = JSON.parse(h.out()) as {
      decoded: { status: string };
      anchorSource: string;
      owner: string;
    };
    expect(parsed).toMatchObject({ decoded: { status: 'valid' }, anchorSource: 'chain', owner: fx.owner });
  });

  it('exits 1 and names the first failure for a presentation that is not the anchored one', async () => {
    const r = await check([], undefined, tampered);
    expect(r.code).toBe(EXIT.refused);
    expect(r.out).toMatch(/hash\s+FAIL\s+\(mismatch\)/);
    expect(r.out).toContain('first failure: hash');
  });

  it('exits 1 when nothing is anchored on the agent', async () => {
    const r = await check([], fakeReader(null));
    expect(r.code).toBe(EXIT.refused);
    expect(r.out).toMatch(/hash\s+FAIL\s+\(anchor_absent\)/);
  });

  it('exits 1 for another owner than the one the presentation was made for', async () => {
    const r = await check(['--owner', '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann']);
    expect(r.code).toBe(EXIT.refused);
    expect(r.out).toMatch(/owner\s+FAIL/);
    expect(r.out).toMatch(/nonce\s+FAIL/);
  });

  it('uses the default requirement when none is given, and a requirement the owner does not meet fails the statement', async () => {
    const h = harness();
    expect(await run(['attest', 'check', file, '--token', TOKEN], h.ctx)).toBe(EXIT.ok);
    const strict = harness();
    const code = await run(
      [
        'attest',
        'check',
        file,
        '--token',
        TOKEN,
        '--requirement-file',
        reqFile({ maxAgeSeconds: 7200, statements: [{ type: 'minAge', years: 70 }] }),
      ],
      strict.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(strict.out()).toMatch(/statement:minAge\s+FAIL\s+\(bound\)/);
  });

  it('accepts the token as its Base58 badge', async () => {
    const r = await check([], undefined);
    const h = harness();
    expect(
      await run(
        ['attest', 'check', file, '--token', fx.tokenAddress, '--requirement-file', reqFile(fx.requirement)],
        h.ctx,
      ),
    ).toBe(EXIT.ok);
    expect(r.code).toBe(EXIT.ok);
  });

  it('reports a chain that cannot be read as a refusal, not a crash', async () => {
    const broken: ChainReader = {
      ...fakeReader(),
      finalizedBlock: () => Promise.reject(new ChainReadError('network', 'down')),
    };
    const h = harness(broken);
    expect(await run(['attest', 'check', file, '--token', TOKEN], h.ctx)).toBe(EXIT.refused);
    expect(h.err()).toContain('the chain could not be read: network');
  });

  it.each([
    [['attest', 'check']],
    [['attest', 'check', 'a', 'b', '--token', TOKEN]],
    [['attest', 'check', file]],
    [['attest', 'check', file, '--token', 'nonsense']],
    [['attest', 'check', file, '--token', TOKEN, '--block', 'abc']],
    [['attest', 'check', file, '--token', TOKEN, '--owner', 'abc']],
    [['attest', 'check', file, '--token', TOKEN, '--network', 'devnet']],
    [
      [
        'attest',
        'check',
        file,
        '--token',
        TOKEN,
        '--requirement-file',
        reqFile({ maxAgeSeconds: 0, statements: [] }),
      ],
    ],
    [['attest', 'check', '/no/such/file', '--token', TOKEN]],
    [['attest', 'frobnicate']],
  ])('is a usage error: %j', async (args) => {
    const h = harness();
    expect(await run(args, h.ctx)).toBe(EXIT.usage);
  });
});

describe('allegedly attest build, its arguments', () => {
  const GOOD = [
    'attest',
    'build',
    '--token',
    TOKEN,
    '--owner',
    fx.owner,
    '--cred-id',
    'a'.repeat(96),
    '--cred-number',
    '0',
    '--identity-index',
    '1',
    '--identity-file',
    '/no/identity.json',
    '--seed-file',
    '/no/seed',
    '--requirement-file',
    REQ,
    '--out',
    '/tmp/never-written.json',
  ];
  it('needs every option', async () => {
    for (const name of [
      '--token',
      '--owner',
      '--cred-id',
      '--cred-number',
      '--identity-index',
      '--identity-file',
      '--seed-file',
      '--requirement-file',
      '--out',
    ]) {
      const at = GOOD.indexOf(name);
      const args = [...GOOD.slice(0, at), ...GOOD.slice(at + 2)];
      const h = harness();
      expect(await run(args, h.ctx), name).toBe(EXIT.usage);
      expect(h.written).toEqual({});
    }
  });
  it.each([
    ['a credential id that is not 96 hex', ['--cred-id', 'abc']],
    ['an owner that is not an account', ['--owner', 'nope']],
    ['a context block that is not a hash', ['--context-block', 'abc']],
    ['a credential number that is not a number', ['--cred-number', 'x']],
  ])('refuses %s, writing nothing', async (_n, override) => {
    const args = [...GOOD];
    const at = args.indexOf(override[0]!);
    if (at === -1) args.push(...override);
    else args.splice(at, 2, ...override);
    const h = harness();
    expect(await run(args, h.ctx)).toBe(EXIT.usage);
    expect(h.written).toEqual({});
  });
  it('prints its help', async () => {
    const h = harness();
    expect(await run(['attest', 'build', '--help'], h.ctx)).toBe(EXIT.ok);
    expect(h.out()).toContain('allegedly attest build');
    expect(h.out()).toContain('prove a verified human');
    expect(h.out()).toContain('self-asserted');
  });
});
