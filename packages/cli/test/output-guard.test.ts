// F6: the CLI has ONE output path. Whatever a command writes to stdout or stderr, text or JSON, is guarded before it reaches the sink,
// so no card, registry, seller or input can send control, escape, bidirectional, zero-width, variation-selector or tag characters to a
// terminal. This file (1) drives a probe command through the real `run`, (2) runs every command that prints outside text with hostile
// text in its input and asserts nothing hidden reaches the sink, and (3) scans the CLI sources and fails if any file writes to a stream
// outside that path.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BADGE_EXTENSION_URI,
  badgeCaip19,
  badgeShort,
  sha256Hex,
  type ChainReader,
} from '@allegedly-autonomous/core';
import { EXIT, UsageError, run, type CliContext, type Command } from '../src/index.js';
import { FIXTURES_DIR } from '../../core/test/support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from '../../core/test/support/recorded-reader.js';
import { build, compressedOf, key } from '../../core/test/support/link-world.js';

// code points that hide or reorder text, written again here on purpose (the guard's list is in core's hidden-text.ts); newline excepted
const HIDDEN: [number, number][] = [
  [0x0000, 0x0009],
  [0x000b, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff9, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
];
const hiddenIn = (text: string): number[] =>
  [...text].map((c) => c.codePointAt(0)!).filter((cp) => HIDDEN.some(([a, b]) => cp >= a && cp <= b));

const cp = (n: number): string => String.fromCodePoint(n);
/** Every kind in one string: escape sequence, carriage return, bell, bidi override, zero-width space, tag, variation selector, U+206A, U+1BCA1. */
const HOSTILE = `EVIL${cp(0x1b)}[2J\r${cp(7)}${cp(0x202e)}${cp(0x200b)}${cp(0xe0041)}${cp(0xfe0f)}${cp(0x206a)}${cp(0x1bca1)}`;
/** The kinds that the card parser's own (older) list does not refuse, so they reach a printed card name. */
const PARSER_BLIND = `EVIL${cp(0xe0041)}${cp(0xfe0f)}${cp(0x1bca1)}`;

interface Harness {
  ctx: CliContext;
  out(): string;
  err(): string;
  all(): string;
}
function harness(
  reader: ChainReader = new RecordedChainReader([]),
  files: Record<string, string> = {},
  extra: Partial<CliContext> = {},
): Harness {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    env: {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: (path) =>
      path in files ? Promise.resolve(files[path]!) : Promise.reject(new Error('no such file')),
    writeText: () => Promise.reject(new Error('no files are written here')),
    now: () => new Date(1_796_300_000 * 1000),
    makeReader: () => reader,
    ...extra,
  };
  return { ctx, out: () => out.join(''), err: () => err.join(''), all: () => out.join('') + err.join('') };
}

describe('the one output path', () => {
  const probe: Command = {
    name: 'probe',
    summary: 'writes hostile text every way a command can',
    usage: `usage ${HOSTILE}`,
    async run(args, ctx) {
      ctx.stdout(`text ${HOSTILE}\n`);
      ctx.stderr(`diagnostic ${HOSTILE}\n`);
      ctx.stdout(`${JSON.stringify({ value: HOSTILE, list: [HOSTILE] }, null, 2)}\n`);
      ctx.stderr(`${JSON.stringify({ error: HOSTILE })}\n`);
      if (args[0] === 'usage') throw new UsageError(`bad ${HOSTILE}`);
      if (args[0] === 'crash') throw new Error(`crashed ${HOSTILE}`);
      return EXIT.ok;
    },
  };

  it('guards text and JSON on stdout and on stderr, whatever the command writes', async () => {
    const h = harness();
    expect(await run(['probe'], h.ctx, [probe])).toBe(EXIT.ok);
    expect(hiddenIn(h.out())).toEqual([]);
    expect(hiddenIn(h.err())).toEqual([]);
    // the text got through, with the hidden characters replaced
    expect(h.out()).toContain('text EVIL?[2J');
    expect(h.err()).toContain('diagnostic EVIL?[2J');
  });

  it('keeps the data of JSON: a hidden character is written as an escape, and the value is the same', async () => {
    const h = harness();
    await run(['probe'], h.ctx, [probe]);
    const jsonStart = h.out().indexOf('{');
    const parsed = JSON.parse(h.out().slice(jsonStart)) as { value: string; list: string[] };
    expect(parsed.value).toBe(HOSTILE);
    expect(parsed.list).toEqual([HOSTILE]);
    const errJson = JSON.parse(h.err().slice(h.err().indexOf('{'))) as { error: string };
    expect(errJson.error).toBe(HOSTILE);
  });

  it('guards the usage error and the unexpected error that run prints, and the unknown command name', async () => {
    for (const args of [
      ['probe', 'usage'],
      ['probe', 'crash'],
    ]) {
      const h = harness();
      await run(args, h.ctx, [probe]);
      expect(hiddenIn(h.all()), args.join(' ')).toEqual([]);
      expect(h.err()).toContain('EVIL');
    }
    const unknown = harness();
    expect(await run([HOSTILE], unknown.ctx, [probe])).toBe(EXIT.usage);
    expect(hiddenIn(unknown.all())).toEqual([]);
  });

  it('guards the prompt of a confirmation too (the context built on the real streams guards it)', () => {
    const context = readFileSync(
      resolve(fileURLToPath(new URL('../src/context.ts', import.meta.url))),
      'utf8',
    );
    expect(context).toContain('rl.question(guardedText(prompt))');
    expect(context).toContain('return guardContext({');
  });
});

describe('every command that prints outside text, with hostile text in its input', () => {
  const cardFixture = JSON.parse(
    readFileSync(resolve(FIXTURES_DIR, 'agent-ext/testnet-agent-0.json'), 'utf8'),
  ) as {
    registry: {
      keyRegistry: { index: string; subindex: string };
      agentRegistry: { index: string; subindex: string };
    };
    token: string;
    block: { hash: string; height: string };
    calls: RecordedCall[];
  };
  const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

  /** The recorded agent, with the card hash replaced so that a card the test serves is the pinned one. */
  function agentReader(hashHex: string): ChainReader {
    const base = new RecordedChainReader(cardFixture.calls);
    return {
      genesisHash: () => base.genesisHash(),
      finalizedBlock: () => base.finalizedBlock(),
      blockInfo: (hash) =>
        Promise.resolve({ hash, height: cardFixture.block.height, slotTime: 'x', finalized: true }),
      moduleRefAt: (c, b) => base.moduleRefAt(c, b),
      encodeParameter: (a) => base.encodeParameter(a),
      invoke: (a) => base.invoke(a),
      decodeReturn: async (a) => {
        const decoded = (await base.decodeReturn(a)) as { Some: Record<string, unknown>[] };
        if (a.entrypoint !== 'agentOf') return decoded;
        const copy = structuredClone(decoded);
        copy.Some[0]!['metadata_hash'] = {
          Some: [(hashHex.match(/../g) ?? []).map((h) => String(parseInt(h, 16)))],
        };
        return copy;
      },
    };
  }

  it('card check: a card name, a service and a registration that the card parser lets through', async () => {
    const short = badgeShort(cardFixture.registry as never, cardFixture.token);
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        name: PARSER_BLIND,
        description: PARSER_BLIND,
        x402Support: true,
        services: [{ name: PARSER_BLIND, endpoint: `https://agent.example/${PARSER_BLIND}` }],
        capabilities: {
          extensions: [{ uri: BADGE_EXTENSION_URI, params: { tokenAddress: badgeCaip19(GENESIS, short) } }],
        },
        registrations: [{ agentId: 1, agentRegistry: PARSER_BLIND }],
      }),
    );
    const h = harness(
      agentReader(sha256Hex(bytes)),
      {},
      {
        fetchCard: (url) => Promise.resolve({ ok: true, bytes, finalUrl: url, redirects: 0 }),
      },
    );
    await run(['card', 'check', cardFixture.token], h.ctx);
    expect(h.out()).toContain('EVIL');
    expect(hiddenIn(h.all())).toEqual([]);
    const j = harness(
      agentReader(sha256Hex(bytes)),
      {},
      {
        fetchCard: (url) => Promise.resolve({ ok: true, bytes, finalUrl: url, redirects: 0 }),
      },
    );
    await run(['card', 'check', cardFixture.token, '--json'], j.ctx);
    expect(hiddenIn(j.all())).toEqual([]);
  });

  it('bind status and key status: an owner a registry names', async () => {
    const world = build({ agent: { keyOwner: HOSTILE } });
    const publicKey = compressedOf(key);
    const bind = harness(world.reader);
    await run(['bind', 'status', '--public-key', publicKey, '--network', 'testnet'], bind.ctx);
    expect(bind.out()).toContain('EVIL');
    expect(hiddenIn(bind.all())).toEqual([]);
    const bindJson = harness(world.reader);
    await run(['bind', 'status', '--public-key', publicKey, '--json'], bindJson.ctx);
    expect(hiddenIn(bindJson.all())).toEqual([]);
    expect(bindJson.out()).toContain('EVIL');
    const keyStatus = harness(world.reader);
    await run(['key', 'status', '--public-key', publicKey], keyStatus.ctx);
    expect(hiddenIn(keyStatus.all())).toEqual([]);
  });

  it('link check: an owner a registry names, in text and JSON', async () => {
    const b = build();
    const hostile = {
      ...b.reader,
      decodeReturn: async (a: Parameters<typeof b.reader.decodeReturn>[0]) => {
        const decoded = (await b.reader.decodeReturn(a)) as { Some?: Record<string, unknown>[] };
        if (a.entrypoint !== 'agentOf' || decoded.Some === undefined) return decoded;
        const copy = structuredClone(decoded) as { Some: Record<string, unknown>[] };
        copy.Some[0]!['owner_account'] = HOSTILE;
        return copy;
      },
    };
    for (const flags of [[], ['--json']]) {
      const h = harness(hostile, {}, { makeEvm: () => b.evm, fetchCard: b.fetchCard });
      await run(['link', 'check', '6b06000000000000', ...flags], h.ctx);
      expect(h.out(), flags.join(' ')).toContain('EVIL');
      expect(hiddenIn(h.all()), flags.join(' ')).toEqual([]);
    }
  });

  it("resolve: a seller's requirements are printed in the receipt, as JSON, and its refusal on stderr", async () => {
    const files = {
      '/p.json': JSON.stringify({ x402Version: 2, payload: {}, accepted: { scheme: HOSTILE } }),
      '/r.json': JSON.stringify({
        scheme: HOSTILE,
        network: HOSTILE,
        asset: HOSTILE,
        amount: '1',
        payTo: HOSTILE,
        extra: { name: HOSTILE, version: HOSTILE },
      }),
    };
    const h = harness(new RecordedChainReader([]), files);
    await run(['resolve', '/p.json', '--requirements', '/r.json'], h.ctx);
    expect(h.out()).toContain('EVIL');
    expect(hiddenIn(h.all())).toEqual([]);
    // the JSON on stdout still parses, and holds the seller's text unchanged
    expect(JSON.stringify(JSON.parse(h.out()))).toContain('EVIL');
  });

  it('replay, bundle verify, log verify, audit, mandate, attest and modules: hostile text in a file or an argument', async () => {
    const files: Record<string, string> = {
      '/receipt.json': JSON.stringify({ v: '2', id: HOSTILE, body: { type: HOSTILE } }),
      '/bundle.json': JSON.stringify({
        v: HOSTILE,
        manifest: { type: HOSTILE, parts: [{ name: HOSTILE }] },
        receipts: [HOSTILE],
      }),
      '/log.jsonl': `${JSON.stringify({ seq: HOSTILE, kind: HOSTILE, receiptId: HOSTILE, prev: HOSTILE, hash: HOSTILE })}\nnot json ${HOSTILE}\n`,
      '/agent.jsonl': `${JSON.stringify({ seq: '1', sellerOrigin: HOSTILE })}\n`,
      '/presentation.json': JSON.stringify({ [HOSTILE]: HOSTILE }),
    };
    const invocations: string[][] = [
      ['replay', '/receipt.json'],
      ['replay', '/receipt.json', '--json'],
      ['bundle', 'verify', '/bundle.json'],
      ['bundle', 'verify', '/bundle.json', '--json'],
      ['log', 'verify', '/log.jsonl'],
      ['log', 'verify', '/log.jsonl', '--json'],
      ['audit', '--agent-log', '/agent.jsonl', '--seller', `https://${HOSTILE}`],
      ['audit', '--agent-log', '/agent.jsonl', '--seller', 'http://127.0.0.1:9', '--json'],
      ['mandate', 'check', '--mandate', HOSTILE],
      ['mandate', 'check', '--mandate', HOSTILE, '--json'],
      ['attest', 'check', '/presentation.json', '--token', HOSTILE],
      ['modules', '--network', HOSTILE],
      ['card', 'check', HOSTILE],
      ['key', 'status', '--public-key', HOSTILE],
      ['link', 'check', HOSTILE],
      ['bind', 'status', '--proof', '/receipt.json'],
      ['resolve', HOSTILE, '--requirements', HOSTILE],
      [HOSTILE],
    ];
    for (const argv of invocations) {
      const h = harness(new RecordedChainReader([]), files, {
        fetch: () => Promise.reject(new Error(`unreachable ${HOSTILE}`)),
      });
      await run(argv, h.ctx);
      expect(h.all().length, argv.join(' ').slice(0, 60)).toBeGreaterThan(0);
      expect(hiddenIn(h.all()), argv.join(' ').slice(0, 60)).toEqual([]);
    }
  });
});

describe('no CLI source writes to a stream outside the one path', () => {
  const root = fileURLToPath(new URL('../src', import.meta.url));
  const files = [
    ...readdirSync(root)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => resolve(root, f)),
    ...readdirSync(resolve(root, 'commands'))
      .filter((f) => f.endsWith('.ts'))
      .map((f) => resolve(root, 'commands', f)),
  ];

  it('only context.ts touches process.stdout, process.stderr or the console, and only to build the guarded context', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      if (
        /process\.(stdout|stderr)|console\.|\.write\(|createWriteStream|fs\.write(File)?Sync|writeSync\(/.test(
          text,
        ) &&
        !file.endsWith('/context.ts')
      )
        offenders.push(file.slice(root.length));
    }
    expect(offenders).toEqual([]);
    const context = readFileSync(resolve(root, 'context.ts'), 'utf8');
    // the real streams appear only inside guardContext({ ... }) of nodeContext()
    const sinkAt = context.indexOf('process.stdout.write');
    expect(sinkAt).toBeGreaterThan(context.indexOf('return guardContext({'));
    expect(context.match(/process\.stdout/g)).toHaveLength(1);
    expect(context.match(/process\.stderr\.write/g)).toHaveLength(1);
  });

  it('no command reaches for a raw context: they take the one run gives them, and run guards it', () => {
    const index = readFileSync(resolve(root, 'index.ts'), 'utf8');
    expect(index).toContain('const ctx = guardContext(rawContext);');
    // every call of a command is made with that guarded ctx
    expect(index.match(/command\.run\(/g)).toHaveLength(1);
    expect(index).toContain('command.run(rest, ctx)');
    for (const file of files.filter((f) => f.includes('/commands/'))) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/guardContext|nodeContext\(\)|rawContext/);
    }
  });
});
