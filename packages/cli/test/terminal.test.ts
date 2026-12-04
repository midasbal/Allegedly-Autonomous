// L7: every character the link and key commands print goes through the terminal guard (printable.ts), so a registry or a card cannot
// send control, escape or bidirectional characters to a terminal. The owner string below is what a registry (or a node answering
// for one) could return: nothing makes a real Concordium owner look like this, which is exactly why the guard is on the output and
// not on the shape of one field.
import { describe, expect, it } from 'vitest';
import { hexToBytes } from '@allegedly-autonomous/core';
import { EXIT, run, type CliContext } from '../src/index.js';
import { printable, safeJson, safeLines } from '../src/printable.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';
import { build, compressedOf, key, owner } from '../../core/test/support/link-world.js';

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

// every kind in one string: an escape sequence that clears the screen, a bidirectional override, a zero-width space, a tag character,
// a variation selector, a carriage return and a bell
const EVIL = `EVIL${String.fromCodePoint(0x1b)}[2J${String.fromCodePoint(0x202e)}${String.fromCodePoint(0x200b)}${String.fromCodePoint(0xe0041)}${String.fromCodePoint(0xfe0f)}\r${String.fromCodePoint(7)}`;

function harness(reader: RecordedChainReader | ReturnType<typeof build>['reader']) {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    env: {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: () => Promise.reject(new Error('no files')),
    writeText: () => Promise.reject(new Error('no files')),
    now: () => new Date(1_796_300_000 * 1000),
    makeReader: () => reader,
  };
  return { ctx, out: () => out.join(''), err: () => err.join('') };
}

describe('the guard', () => {
  it('printable() replaces every hidden code point, the tag block and the variation selectors included, and cuts', () => {
    for (const [low, high] of HIDDEN) {
      for (const cp of new Set([low, high]))
        expect(printable(`a${String.fromCodePoint(cp)}b`), `U+${cp.toString(16)}`).toBe('a?b');
    }
    expect(hiddenIn(printable(EVIL))).toEqual([]);
    expect(printable('x'.repeat(500), 50)).toBe(`${'x'.repeat(50)}...`);
  });

  it('safeLines() keeps the line feed and replaces everything else that is hidden', () => {
    expect(safeLines(`one${String.fromCodePoint(0x1b)}[31m\ntwo${String.fromCodePoint(0x202e)}\n`)).toBe(
      'one?[31m\ntwo?\n',
    );
    expect(hiddenIn(safeLines(EVIL))).toEqual([]);
  });

  it('safeJson() writes a hidden code point as a JSON escape, so the data is the same and nothing raw is left', () => {
    const json = JSON.stringify({ v: EVIL, high: String.fromCodePoint(0xe0041) }, null, 2);
    const safe = safeJson(json);
    expect(hiddenIn(safe.replaceAll('\n', ''))).toEqual([]);
    expect(JSON.parse(safe)).toEqual({ v: EVIL, high: String.fromCodePoint(0xe0041) });
  });
});

describe('allegedly link check', () => {
  // the registry's owner of the CIS-8004 agent is hostile text: it is printed on the "agent" line and in a check
  const hostile = () => {
    const b = build();
    return {
      ...b,
      reader: {
        ...b.reader,
        decodeReturn: async (a: Parameters<typeof b.reader.decodeReturn>[0]) => {
          const decoded = (await b.reader.decodeReturn(a)) as { Some?: Record<string, unknown>[] };
          if (a.entrypoint !== 'agentOf' || decoded.Some === undefined) return decoded;
          const copy = structuredClone(decoded) as { Some: Record<string, unknown>[] };
          copy.Some[0]!['owner_account'] = EVIL;
          return copy;
        },
      },
    };
  };

  it('prints no hidden or escape character, in text, from a registry whose owner string carries them', async () => {
    const b = hostile();
    const h = harness(b.reader);
    h.ctx.makeEvm = () => b.evm;
    h.ctx.fetchCard = b.fetchCard;
    const code = await run(['link', 'check', '6b06000000000000'], h.ctx);
    expect(code).toBe(EXIT.refused);
    // the hostile text is on the screen, as visible characters, and in no raw control form
    expect(h.out()).toContain('owned by EVIL?[2J');
    expect(hiddenIn(h.out())).toEqual([]);
  });

  it('prints no raw hidden or escape character in JSON either, and the data is still the same', async () => {
    const b = hostile();
    const h = harness(b.reader);
    h.ctx.makeEvm = () => b.evm;
    h.ctx.fetchCard = b.fetchCard;
    await run(['link', 'check', '6b06000000000000', '--json'], h.ctx);
    expect(hiddenIn(h.out().replaceAll('\n', ''))).toEqual([]);
    expect((JSON.parse(h.out()) as { cis: { owner: string } }).cis.owner).toBe(EVIL);
  });
});

describe('allegedly key status', () => {
  // a world whose registry modules are the ones the trusted set holds, and whose key owner is hostile text
  const CIS8 = '3236c12fade1b559935906df2e0e43a372234eac5d40599d6e6cb12cdd6b9afd';
  const CIS8004 = '0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb';
  const world = () => {
    const b = build({ agent: { keyOwner: EVIL } });
    return {
      ...b.reader,
      genesisHash: () => b.reader.genesisHash(),
      finalizedBlock: () => b.reader.finalizedBlock(),
      blockInfo: (h: string) => b.reader.blockInfo(h),
      encodeParameter: (a: Parameters<typeof b.reader.encodeParameter>[0]) => b.reader.encodeParameter(a),
      invoke: (a: Parameters<typeof b.reader.invoke>[0]) => b.reader.invoke(a),
      decodeReturn: (a: Parameters<typeof b.reader.decodeReturn>[0]) => b.reader.decodeReturn(a),
      moduleRefAt: (c: { index: string }) => Promise.resolve(c.index === '12801' ? CIS8 : CIS8004),
    };
  };

  it('prints no hidden or escape character, in text or in JSON, when the registry says the key is owned by hostile text', async () => {
    const publicKey = compressedOf(key);
    const text = harness(world());
    await run(['key', 'status', '--public-key', publicKey], text.ctx);
    // the owner string reached the screen (the by-key lookup names it), without a raw control character
    expect(text.out()).toContain('owned by EVIL?[2J');
    expect(hiddenIn(text.out())).toEqual([]);
    const json = harness(world());
    await run(['key', 'status', '--public-key', publicKey, '--json'], json.ctx);
    expect(hiddenIn(json.out().replaceAll('\n', ''))).toEqual([]);
    expect(JSON.stringify(JSON.parse(json.out()))).toContain('EVIL');
    expect(owner.address).not.toBe(EVIL);
    void hexToBytes;
  });
});
