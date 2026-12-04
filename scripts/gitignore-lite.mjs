// A small reader of .gitignore for the checks of this repository: which paths would git leave out. It supports what the project's
// .gitignore uses: plain names, `dir/` patterns, `*` and `**` wildcards, a leading `/` anchor, comments, and `!` negations, applied
// in order (the last matching pattern wins). It does not implement every rule of git (character classes and escapes are not
// handled), and a file below an ignored directory stays ignored unless the directory itself is re-included, as in git.
//
//   node scripts/gitignore-lite.mjs <repository root> [<folder>]   lists the files under <folder> (default: everything) that git
//                                                                  would NOT ignore, one per line, then a count
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @param {string} pattern */
function toRegExp(pattern) {
  let p = pattern;
  const anchored = p.startsWith('/') || p.slice(0, -1).includes('/');
  p = p.replace(/^\//, '');
  let source = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') {
      // `**/` matches zero or more directories; a trailing `**` matches everything below
      if (p[i + 2] === '/') {
        source += '(?:.*/)?';
        i += 2;
      } else {
        source += '.*';
        i += 1;
      }
    } else if (c === '*') source += '[^/]*';
    else if (c === '?') source += '[^/]';
    else source += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(anchored ? `^${source}$` : `^(?:.*/)?${source}$`);
}

/** @param {string} text */
export function parseGitignore(text) {
  return text
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.trim() !== '' && !l.startsWith('#'))
    .map((l) => {
      const negated = l.startsWith('!');
      let pattern = negated ? l.slice(1) : l;
      const dirOnly = pattern.endsWith('/');
      if (dirOnly) pattern = pattern.slice(0, -1);
      return { negated, dirOnly, regexp: toRegExp(pattern) };
    });
}

/**
 * Whether a path (relative to the root, with `/`) is ignored. Every parent directory is tested first: a path below an ignored
 * directory is ignored, whatever the patterns say about the path itself.
 * @param {{negated: boolean, dirOnly: boolean, regexp: RegExp}[]} rules
 * @param {string} path
 * @param {boolean} isDirectory
 */
export function isIgnored(rules, path, isDirectory) {
  const parts = path.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const sub = parts.slice(0, i).join('/');
    const isDir = i < parts.length || isDirectory;
    let ignored = false;
    for (const rule of rules) {
      if (rule.dirOnly && !isDir) continue;
      if (rule.regexp.test(sub)) ignored = !rule.negated;
    }
    if (ignored) return true;
  }
  return false;
}

/**
 * Every file under `dir` (default: the root) that git would not ignore, relative to the root, with `/`. The folders `.git` and
 * `node_modules` are never entered.
 * @param {string} root
 * @param {string} [dir]
 * @returns {string[]}
 */
export function listTracked(root, dir = '.') {
  const rules = parseGitignore(readFileSync(join(root, '.gitignore'), 'utf8'));
  const out = [];
  const walk = (abs) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = join(abs, entry.name);
      const rel = relative(root, full).split(sep).join('/');
      if (entry.isDirectory()) {
        if (!isIgnored(rules, rel, true)) walk(full);
      } else if (entry.isFile() && !isIgnored(rules, rel, false)) out.push(rel);
    }
  };
  walk(join(root, dir));
  return out.sort();
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [root, folder] = process.argv.slice(2);
  if (root === undefined) {
    process.stderr.write('usage: node scripts/gitignore-lite.mjs <repository root> [<folder>]\n');
    process.exitCode = 2;
  } else {
    const files = listTracked(root, folder ?? '.');
    process.stdout.write(`${files.join('\n')}\n${files.length} files\n`);
  }
}
