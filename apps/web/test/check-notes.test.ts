import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { explainCheck } from '../src/lib/app/check-notes';

// Every check of a replay or of a bundle that can end as a warning or a skip has a plain sentence under its technical line. The
// sites are read out of the core's own sources, so a warning or a skip added there without a sentence here fails this test.
const repo = fileURLToPath(new URL('../../..', import.meta.url));
const DASH = String.fromCharCode(0x2014);

const SOURCES = [
  'packages/core/src/replay-v2.ts',
  'packages/core/src/replay.ts',
  'packages/core/src/bundle.ts',
  'packages/core/src/link.ts',
  'packages/core/src/attestation.ts',
];

interface Site {
  file: string;
  name: string;
  result: 'warn' | 'skip';
  where: string;
}

/** The name of the check an add(...) call names: a literal, a template (its holes made "x"), or a variable resolved to its constant. */
function nameOf(text: string, at: number): string | null {
  const before = text.slice(Math.max(0, at - 700), at);
  const calls = [...before.matchAll(/\badd\(\s*(`[^`]*`|'[^']*'|[A-Za-z_][\w.]*(?:\([^)]*\))?)\s*,/g)];
  const last = calls.at(-1)?.[1];
  if (last === undefined) return null;
  if (last.startsWith("'")) return last.slice(1, -1);
  if (last.startsWith('`')) return last.slice(1, -1).replace(/\$\{[^}]*\}/g, 'x');
  if (last.startsWith('label(')) return 'read.x';
  const constant = [...text.slice(0, at).matchAll(new RegExp(`const ${last} = '([^']+)'`, 'g'))].at(-1)?.[1];
  return constant ?? `(variable ${last})`;
}

function sites(): Site[] {
  const out: Site[] = [];
  for (const file of SOURCES) {
    const text = readFileSync(join(repo, file), 'utf8');
    for (const m of text.matchAll(/'(warn|skip)'/g)) {
      const start = text.lastIndexOf('\n', m.index) + 1;
      const line = text.slice(start, text.indexOf('\n', m.index));
      // not a call that makes a result: a type, a comparison, or a list of the results
      if (
        /\btype\b|[!=]==\s*'(?:warn|skip)'|'(?:warn|skip)'\s*[!=]==|'pass'\s*\|\s*'fail'|\|\s*'warn'|'warn'\s*\|/.test(
          line,
        )
      )
        continue;
      const name = nameOf(text, m.index);
      if (name === null) continue;
      out.push({
        file,
        name,
        result: m[1] as 'warn' | 'skip',
        where: `${file}:${text.slice(0, m.index).split('\n').length}`,
      });
    }
  }
  return out;
}

describe('the plain line under a warning or a skip', () => {
  const found = sites();

  it('finds the warn and skip sites of the verifier’s sources (the number is pinned, so a pattern that stops matching fails)', () => {
    expect(found.length).toBeGreaterThanOrEqual(30);
    const names = new Set(found.map((s) => s.name));
    for (const expected of [
      'recorder.accountable',
      'recorder.signature',
      'chain',
      'chain.registry',
      'chain.nodes',
      'settlement',
      'modules.trusted',
      'reads.coverage',
      'verdict.reevaluated',
      'log.anchors',
      'anchors.online',
      'log.segment',
      'receipts.recorder',
      'agentLog.segment',
      'freshness',
    ])
      expect(names, expected).toContain(expected);
  });

  it('has a sentence for every check that can warn or skip, found in the sources', () => {
    const missing = found
      .filter((s) => !s.name.startsWith('(variable'))
      .filter((s) => explainCheck(s.name, s.result, '') === null)
      .map((s) => `${s.where}: ${s.name} ${s.result}`);
    expect(missing).toEqual([]);
  });

  it('has one for the attestation checks that skip after another one did not pass, which the source builds in a loop', () => {
    for (const name of ['proof', 'status', 'owner', 'nonce', 'context', 'freshness', 'statement:range'])
      expect(explainCheck(name, 'skip', 'proof_not_verified'), name).not.toBeNull();
  });

  it('says nothing for a pass or a fail, and nothing for a check it does not know', () => {
    expect(explainCheck('recorder.accountable', 'pass', 'x')).toBeNull();
    expect(explainCheck('recorder.accountable', 'fail', 'x')).toBeNull();
    expect(explainCheck('something.new', 'warn', 'x')).toBeNull();
    expect(explainCheck('something.new', 'skip', 'x')).toBeNull();
  });

  it('explains the recorder that nobody stands behind, in the words of the brief', () => {
    expect(
      explainCheck(
        'recorder.accountable',
        'warn',
        'the recorder key was not an accountable agent at block height 51885280: key_not_bound',
      ),
    ).toBe(
      'Signed by a recorder key that had no registered owner at that block. The chain reads still check out, but nobody stands behind the signature.',
    );
  });

  it('tells the reasons of one check apart where they mean different things', () => {
    const accountable = (reason: string) =>
      explainCheck(
        'recorder.accountable',
        'warn',
        `the recorder key was not an accountable agent at block height 5: ${reason}`,
      );
    expect(
      new Set([
        accountable('key_not_bound'),
        accountable('key_revoked'),
        accountable('key_bound_no_active_agent'),
      ]).size,
    ).toBe(3);
    const settlement = (detail: string) => explainCheck('settlement', 'skip', detail);
    expect(settlement('no settlement addendum')).not.toBe(
      settlement('no EVM endpoint was supplied to confirm the settlement transaction'),
    );
    expect(settlement('this reader cannot read a transaction, so the settlement was not checked')).not.toBe(
      settlement('no settlement addendum'),
    );
    const chain = (detail: string) => explainCheck('chain', 'skip', detail);
    expect(chain('the payment was refused before any chain read')).not.toBe(
      chain('the receipt records a chain read failure, so there are no reads to replay'),
    );
  });

  it('is plain: no em dash, no raw code in a sentence, and each ends as a sentence', () => {
    const samples: [string, 'warn' | 'skip', string][] = found
      .filter((s) => !s.name.startsWith('(variable'))
      .map((s) => [s.name, s.result, ''] as [string, 'warn' | 'skip', string]);
    for (const [name, result, detail] of samples) {
      const note = explainCheck(name, result, detail);
      expect(note, name).not.toBeNull();
      expect(note!.includes(DASH), name).toBe(false);
      expect(note!, name).toMatch(/[.]$/);
      expect(note!, name).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
      expect(note!.length, name).toBeGreaterThan(30);
    }
  });

  it('is shown under the technical line of a warning or a skip, and under no other', () => {
    const parts = readFileSync(join(repo, 'apps/web/src/components/app/checks.tsx'), 'utf8');
    expect(parts).toContain('explainCheck(c.name, c.result, c.detail)');
    expect(parts).toContain('className="check__plain"');
    // the technical line stays: the plain one is added after it
    expect(parts.indexOf('check__detail')).toBeLessThan(parts.indexOf('check__plain'));
  });
});
