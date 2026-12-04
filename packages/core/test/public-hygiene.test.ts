// The repository is public: nothing in a file that git does not ignore may name a private place of the machine it was made on.
// Forbidden in any such file: an absolute path under the machine's root home, the names of the private working folders (secrets,
// evidence copies, scratch, data), the folder of the assistant's scratch files, and the machine's hostname.
//
// The hostname is not written here (that would put it in the repository): the test holds its SHA-256 and compares it with the
// SHA-256 of every hostname-shaped word of every file, and with the name of the machine it runs on.
//
// The set of files is what git would not ignore, read from .gitignore by scripts/gitignore-lite.mjs (git itself is not run).
// It also covers files that are not tracked yet but not ignored, so a new file is checked before it is added.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(new URL('../../..', import.meta.url).pathname);
const lite = (await import(pathToFileURL(resolve(root, 'scripts/gitignore-lite.mjs')).href)) as {
  listTracked(root: string, dir?: string): string[];
  parseGitignore(text: string): unknown[];
  isIgnored(rules: unknown[], path: string, isDirectory: boolean): boolean;
};

// the patterns are written in pieces so that this file does not match itself
const FORBIDDEN: [string, RegExp][] = [
  ['an absolute path under /' + 'root/', new RegExp('/ro' + 'ot/')],
  ['a path under ~/' + 'aa-', new RegExp('~/aa' + '-')],
  ['the name of a private working folder', new RegExp('\\baa' + '-(secrets|evidence|scratch|data)\\b')],
  ['the scratch folder of the assistant', new RegExp('/tmp/' + 'claude')],
  ['an absolute path under /' + 'home/', new RegExp('/ho' + 'me/[a-z]')],
];
const HOSTNAME_SHA256 = '7b1c7c796f36bcf7da513a53137260d723f9fc59c6a2c12668f294c92b299e34';
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

const files = lite.listTracked(root);
const textOf = (file: string): string | null => {
  const path = resolve(root, file);
  if (statSync(path).size > 6_000_000) return null;
  return readFileSync(path, 'latin1');
};

describe('the files git would include', () => {
  it('are many (the walk is not empty), and include the evidence folder and its logs and receipt stores', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files).toContain('README.md');
    expect(files.some((f) => f.startsWith('evidence/') && f.endsWith('.log'))).toBe(true);
    expect(files.some((f) => /^evidence\/.*\/data\/receipts\/receipts\.jsonl$/.test(f))).toBe(true);
    // and not what .gitignore leaves out
    expect(files.some((f) => f.includes('node_modules/') || f.startsWith('.git/'))).toBe(false);
    expect(files.some((f) => f.endsWith('.tsbuildinfo') || f.includes('/dist/'))).toBe(false);
  });

  it.each(FORBIDDEN)('hold no %s', (_what, pattern) => {
    const offenders: string[] = [];
    for (const file of files) {
      const text = textOf(file);
      if (text !== null && pattern.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("hold no word that is the machine's hostname, and the machine running this test is not named in them either", () => {
    const offenders: string[] = [];
    const here = hostname().toLowerCase();
    for (const file of files) {
      const text = textOf(file);
      if (text === null) continue;
      const words = new Set(text.split(/[^A-Za-z0-9-]+/).filter((w) => w.length >= 5 && w.length <= 40));
      for (const w of words)
        if (sha(w.toLowerCase()) === HOSTNAME_SHA256 || w.toLowerCase() === here) offenders.push(file);
    }
    expect([...new Set(offenders)]).toEqual([]);
  });

  it('the checks above can fail: each pattern matches what it is meant to catch', () => {
    // one sample for each pattern, in the order of FORBIDDEN
    const samples = [
      '/ro' + 'ot/project',
      '~/aa' + '-evidence',
      'the aa' + '-scratch folder',
      '/tmp/' + 'claude-0/x',
      '/ho' + 'me/someone',
    ];
    FORBIDDEN.forEach(([what, pattern], i) => expect(pattern.test(samples[i]!), what).toBe(true));
    expect(samples).toHaveLength(FORBIDDEN.length);
    // the hostname rule is a hash comparison: a word with that hash is caught, any other is not
    expect(sha('some-other-host')).not.toBe(HOSTNAME_SHA256);
  });
});
