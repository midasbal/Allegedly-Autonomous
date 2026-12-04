#!/usr/bin/env node
// Secrets sweep. Looks for the PRIVATE values held in a secrets directory inside one or more roots (the repository, the evidence
// folders, the scratch folder), and reports where they are, without ever printing a value or a part of one.
//
//   node scripts/secrets-sweep.mjs --secrets <dir> --root <dir> [--root <dir> ...] [--exclude <dir> ...]
//
// Why not every string of every secret file: a secrets directory holds public values next to private ones (a verify key beside a
// sign key, an account address, the commitments of an identity object), and public values appear legitimately in receipts, fixtures
// and vectors. Searching for them buries a real leak. So each file is first RECOGNISED as one of the kinds this repository writes or
// reads (table in README.md, section "The secrets sweep"), and only the private fields of that kind become needles:
//
//   seed          a BIP-39 phrase (12 to 24 lower-case words). Needles: the phrase with whitespace normalised (also found when a
//                 root file wraps it over lines), and the BIP-39 seed derived from it (what the code computes and passes on).
//   evm-key       one 0x-prefixed 32-byte hex key. Needle: the whole content.
//   ccd-key       one Ed25519 signing key of 64 hex characters. Needle: the whole content.
//   token         one printable token of 16 to 256 characters, no spaces. Needle: the whole content.
//   wallet-export a Concordium account key export (`accountKeys` at the top or under `value`). Needles: every `signKey`, and any
//                 leaf whose name says it is secret (`encryptionSecretKey`, ...). Public: verifyKey, address, credentials, thresholds.
//   identity      a Concordium identity object (`attributeList` and `preIdentityObject`, at the top or under `value`). Needles:
//                 `signature` and every `chosenAttributes` value of 16 or more characters. Public: preIdentityObject, validTo,
//                 createdAt, maxAccounts.
//   accounts      an index of accounts by label (each value has `address` and `credId`). The code uses only address, credId, cred and
//                 identityIndex, all public. Needles: every other leaf of 16 or more characters, except under a public field name.
//   address-map   a JSON object whose values are all strings and at least one is a valid account address. Needles: every string of
//                 16 or more characters that is not an address.
//   unclassified  anything else. The broad rules apply (every JSON string, every line, every long hex or encoded run of 16 or more
//                 characters), and the file is reported as unclassified because this is where public values cause noise.
//
// In EVERY kind, a value that is a valid Concordium account address (Base58Check, decoded by core's isConcordiumAccount, so the built
// core is required) or an EVM address (0x and 40 hex digits) is public and never a needle; each file's summary says how many were
// dropped. `--exclude <dir>` (repeatable) leaves a directory out of the scan; every exclusion is printed first, with the number of
// files it skips, so that none is silent.
//
// Every needle is searched as it is, and for hex also lower-cased, upper-cased, with and without 0x, and as base64; every needle is
// also searched as base64 of its text. Output: counts, the kind and needle count of each secret file (by its path relative to the
// secrets directory), and for each hit the root file, the secret file, the field path or rule, and the encoding that matched.
//
// Exit codes: 0 nothing found; 1 at least one hit; 2 wrong arguments; 3 the secrets directory held nothing to look for (a sweep
// with no needles proves nothing, so it fails instead of reporting clean).
import { Buffer } from 'node:buffer';
import { pbkdf2Sync } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// The one place that says what a Concordium account address is (Base58Check: the version byte and the checksum), not a pattern.
// It lives in the built core, so the build (`pnpm build`) must have run; without it the sweep stops instead of guessing.
let isConcordiumAccount;
try {
  ({ isConcordiumAccount } = await import(
    new URL('../packages/core/dist/native-ccd.js', import.meta.url).href
  ));
} catch {
  process.stderr.write('the built core is missing: run `pnpm build` once, then run the sweep again\n');
  process.exit(2);
}
/** A value that is a valid Concordium account address or an EVM address (0x and 40 hex digits): public, never a needle. */
export const isPublicAddress = (value) => isConcordiumAccount(value) || /^0x[0-9a-fA-F]{40}$/.test(value);

const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_COLLAPSE_BYTES = 8 * 1024 * 1024;
const MIN_LEAF = 16;
const MIN_HEX = 32;
const MIN_ENCODED = 40;

/** JSON field names that are public in every kind: never a needle in the allow-list mode. */
const PUBLIC_NAMES = new Set([
  'address',
  'credId',
  'cred',
  'identityIndex',
  'verifyKey',
  'publicKey',
  'encryptionPublicKey',
  'threshold',
  'accountAddress',
  'idCredPub',
  'validTo',
  'createdAt',
  'maxAccounts',
  'v',
  'type',
  'environment',
  'net',
  'network',
]);
/** A leaf whose own name says it is secret is a needle in every JSON kind. */
const SECRET_NAME = /secret|private|signkey|seed|mnemonic|passcode|password|passphrase/i;

/** All regular files under a directory, sorted (symbolic links are not followed). */
function* walk(dir, skip = new Set()) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = resolve(dir, entry.name);
    if (skip.has(entry.name) || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* walk(path, skip);
    else if (entry.isFile()) yield path;
  }
}

/** Every string leaf of a JSON value, with its path (`$.a.b.0.c`). */
function* leavesOf(value, path = '$') {
  if (typeof value === 'string') yield { path, name: path.split('.').pop(), text: value };
  else if (Array.isArray(value)) for (const [i, v] of value.entries()) yield* leavesOf(v, `${path}.${i}`);
  else if (value !== null && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) yield* leavesOf(v, `${path}.${k}`);
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** The object that holds the fields of a kind: the top, or `value` below it. Returns [object, path prefix]. */
function bodyOf(json, test) {
  if (isObject(json) && test(json)) return [json, '$'];
  if (isObject(json) && isObject(json.value) && test(json.value)) return [json.value, '$.value'];
  return null;
}

/**
 * Splits a file into a kind and its needles: [{ value, rule, collapse? }], then drops every needle that is a valid account address
 * or an EVM address (public, whatever file or field it sits in) and counts them. Reads only the text given.
 */
export function classify(text) {
  const { kind, needles } = classifyKind(text);
  const kept = needles.filter((n) => !isPublicAddress(n.value));
  return { kind, needles: kept, publicAddresses: needles.length - kept.length };
}

function classifyKind(text) {
  const trimmed = text.trim();
  const single = !trimmed.includes('\n') && !trimmed.includes('\r');
  if (single && /^0x[0-9a-fA-F]{64}$/.test(trimmed))
    return { kind: 'evm-key', needles: [{ value: trimmed, rule: 'whole file' }] };
  if (single && /^[0-9a-f]{64}$/.test(trimmed))
    return { kind: 'ccd-key', needles: [{ value: trimmed, rule: 'whole file' }] };
  const words = trimmed.split(/\s+/).filter((w) => w !== '');
  if ([12, 15, 18, 21, 24].includes(words.length) && words.every((w) => /^[a-z]{3,8}$/.test(w))) {
    const phrase = words.join(' ');
    return {
      kind: 'seed',
      needles: [
        { value: phrase, rule: 'seed phrase', collapse: true },
        {
          value: pbkdf2Sync(phrase.normalize('NFKD'), 'mnemonic', 2048, 64, 'sha512').toString('hex'),
          rule: 'BIP-39 seed derived from the phrase',
        },
      ],
    };
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (json !== undefined) {
    const wallet = bodyOf(json, (o) => isObject(o.accountKeys) && isObject(o.accountKeys.keys));
    if (wallet !== null) {
      const needles = [];
      for (const leaf of leavesOf(json))
        if ((leaf.name === 'signKey' || SECRET_NAME.test(leaf.name)) && leaf.text.length >= MIN_LEAF)
          needles.push({ value: leaf.text, rule: leaf.path });
      return { kind: 'wallet-export', needles };
    }
    const identity = bodyOf(json, (o) => isObject(o.attributeList) && isObject(o.preIdentityObject));
    if (identity !== null) {
      const [body, prefix] = identity;
      const needles = [];
      if (typeof body.signature === 'string' && body.signature.length >= MIN_LEAF)
        needles.push({ value: body.signature, rule: `${prefix}.signature` });
      const chosen = body.attributeList.chosenAttributes;
      for (const leaf of leavesOf(chosen ?? {}, `${prefix}.attributeList.chosenAttributes`))
        if (leaf.text.length >= MIN_LEAF) needles.push({ value: leaf.text, rule: leaf.path });
      for (const leaf of leavesOf(body))
        if (
          SECRET_NAME.test(leaf.name) &&
          leaf.text.length >= MIN_LEAF &&
          !needles.some((n) => n.value === leaf.text)
        )
          needles.push({ value: leaf.text, rule: leaf.path.replace(/^\$/, prefix) });
      return { kind: 'identity', needles };
    }
    if (
      isObject(json) &&
      Object.keys(json).length > 0 &&
      Object.values(json).every(
        (v) => isObject(v) && typeof v.address === 'string' && typeof v.credId === 'string',
      )
    ) {
      const needles = [];
      for (const leaf of leavesOf(json))
        if (!PUBLIC_NAMES.has(leaf.name) && leaf.text.length >= MIN_LEAF)
          needles.push({ value: leaf.text, rule: leaf.path });
        else if (SECRET_NAME.test(leaf.name) && leaf.text.length >= MIN_LEAF)
          needles.push({ value: leaf.text, rule: leaf.path });
      return { kind: 'accounts', needles };
    }
    // a flat map of strings in which at least one value is a valid account address: addresses are public (dropped by classify),
    // every other string of 16 or more characters is a needle
    if (
      isObject(json) &&
      Object.keys(json).length > 0 &&
      Object.values(json).every((v) => typeof v === 'string') &&
      Object.values(json).some((v) => isConcordiumAccount(v))
    ) {
      const needles = [];
      for (const leaf of leavesOf(json))
        if (leaf.text.length >= MIN_LEAF) needles.push({ value: leaf.text, rule: leaf.path });
      return { kind: 'address-map', needles };
    }
  }
  // a token is one printable word and is tried LAST: a compact JSON document is also one printable word, and is not a token
  const structured = json !== null && typeof json === 'object';
  if (single && !structured && /^[\x21-\x7e]{16,256}$/.test(trimmed))
    return { kind: 'token', needles: [{ value: trimmed, rule: 'whole file' }] };
  return { kind: 'unclassified', needles: broadNeedles(text, json) };
}

/** The broad rules, for a file of no known kind. */
function broadNeedles(text, json) {
  const found = new Map();
  const add = (value, rule) => {
    const v = value.trim();
    if (v.length >= MIN_LEAF && !found.has(v)) found.set(v, rule);
  };
  const whole = text.trim();
  if (!whole.includes('\n')) add(whole, 'whole file');
  if (json !== undefined) for (const leaf of leavesOf(json)) add(leaf.text, leaf.path);
  // the lines of a JSON document are its pretty-printing (a public address inside `"0": "...",` would make the line a needle):
  // its strings are the leaves above, so the line rule is for text that is not JSON
  const structured = json !== null && typeof json === 'object';
  let n = 0;
  if (!structured)
    for (const line of text.split(/\r?\n/)) {
      n += 1;
      add(line, `line ${n}`);
    }
  for (const m of text.matchAll(new RegExp(`[0-9a-fA-F]{${MIN_HEX},}`, 'g'))) add(m[0], 'hex run');
  for (const m of text.matchAll(new RegExp(`[A-Za-z0-9+/_=-]{${MIN_ENCODED},}`, 'g')))
    add(m[0], 'encoded run');
  return [...found].map(([value, rule]) => ({ value, rule }));
}

/** The needles of a file, in the shape the older callers used (values only). */
export const needlesOf = (text) => classify(text).needles.map((n) => n.value);

/** Every form a needle can take inside a file: [{ buffer, encoding }]. */
export function formsOf(needle) {
  const forms = new Map();
  const put = (text, encoding) => {
    if (text.length >= MIN_LEAF && !forms.has(text)) forms.set(text, encoding);
  };
  put(needle, 'as written');
  if (/^(0x)?[0-9a-fA-F]+$/.test(needle)) {
    const bare = needle.replace(/^0x/, '');
    put(bare, 'without 0x');
    put(bare.toLowerCase(), 'lower case');
    put(`0x${bare.toLowerCase()}`, 'lower case with 0x');
    put(bare.toUpperCase(), 'upper case');
    put(`0x${bare.toUpperCase()}`, 'upper case with 0x');
    if (bare.length % 2 === 0 && bare.length >= 32)
      put(Buffer.from(bare, 'hex').toString('base64'), 'base64 of the bytes');
  }
  put(Buffer.from(needle, 'utf8').toString('base64'), 'base64 of the text');
  return [...forms].map(([text, encoding]) => ({ buffer: Buffer.from(text, 'utf8'), encoding }));
}

/**
 * Sweeps. Returns counts, a summary per secret file (relative path, kind, number of needles) and the hits: for each, the root file,
 * the secret file (relative to the secrets directory), the rule or field path and the encoding. No value or part of one is returned.
 */
export function sweep({ secretsDir, roots, excludes = [] }) {
  const secretsAbs = resolve(secretsDir);
  // an exclusion is never silent: each one is returned (and printed first) with the number of files it keeps from the scan
  const excluded = excludes.map((dir) => {
    const abs = resolve(dir);
    let exists = true;
    try {
      lstatSync(abs);
    } catch {
      exists = false;
    }
    return { dir: abs, exists, files: exists ? [...walk(abs, SKIP_DIRS)].length : 0 };
  });
  const isExcluded = (file) => excluded.some((e) => file === e.dir || file.startsWith(e.dir + sep));
  const summary = [];
  /** form text -> [{ secret, rule, encoding, collapse }] */
  const index = new Map();
  let needleCount = 0;
  for (const file of walk(secretsAbs)) {
    const rel = relative(secretsAbs, file);
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      summary.push({ file: rel, kind: 'unreadable', needles: 0 });
      continue;
    }
    const { kind, needles, publicAddresses } = classify(text);
    summary.push({ file: rel, kind, needles: needles.length, publicAddresses });
    for (const needle of needles) {
      needleCount += 1;
      for (const form of formsOf(needle.value)) {
        const key = form.buffer.toString('latin1');
        const origins = index.get(key) ?? { buffer: form.buffer, origins: [] };
        if (
          !origins.origins.some(
            (o) => o.secret === rel && o.rule === needle.rule && o.encoding === form.encoding,
          )
        )
          origins.origins.push({
            secret: rel,
            rule: needle.rule,
            encoding: form.encoding,
            collapse: needle.collapse === true,
          });
        index.set(key, origins);
      }
    }
  }
  const forms = [...index.values()];
  const hits = [];
  const filesWithHits = new Set();
  let filesScanned = 0;
  let unreadable = 0;
  for (const root of roots) {
    const rootAbs = resolve(root);
    for (const file of walk(rootAbs, SKIP_DIRS)) {
      if (file === secretsAbs || file.startsWith(secretsAbs + sep)) continue;
      if (isExcluded(file)) continue;
      let size;
      try {
        size = lstatSync(file).size;
      } catch {
        unreadable += 1;
        continue;
      }
      let data;
      if (size > MAX_FILE_BYTES) {
        unreadable += 1;
        continue;
      }
      try {
        data = readFileSync(file);
      } catch {
        unreadable += 1;
        continue;
      }
      filesScanned += 1;
      let collapsed = null;
      const seen = new Set();
      for (const { buffer, origins } of forms) {
        let present = data.includes(buffer);
        if (!present && origins.some((o) => o.collapse) && size <= MAX_COLLAPSE_BYTES) {
          collapsed ??= Buffer.from(data.toString('latin1').replace(/\s+/g, ' '), 'latin1');
          present = collapsed.includes(buffer);
        }
        if (!present) continue;
        for (const o of origins) {
          const key = JSON.stringify([o.secret, o.rule, o.encoding]);
          if (seen.has(key)) continue;
          seen.add(key);
          hits.push({
            file: `${rootAbs}${sep}${relative(rootAbs, file)}`,
            secret: o.secret,
            rule: o.rule,
            encoding: o.encoding,
          });
          filesWithHits.add(`${rootAbs}${sep}${relative(rootAbs, file)}`);
        }
      }
    }
  }
  return {
    excluded,
    secretFiles: summary.length,
    needles: needleCount,
    filesScanned,
    unreadable,
    summary,
    hits,
    filesWithHits: [...filesWithHits],
  };
}

function parseArgs(argv) {
  let secretsDir;
  const roots = [];
  const excludes = [];
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (
      (flag === '--secrets' || flag === '--root' || flag === '--exclude') &&
      value !== undefined &&
      !value.startsWith('--')
    ) {
      if (flag === '--secrets') secretsDir = value;
      else if (flag === '--root') roots.push(value);
      else excludes.push(value);
      i += 1;
    } else return null;
  }
  return secretsDir !== undefined && roots.length > 0 ? { secretsDir, roots, excludes } : null;
}

function main(argv) {
  const args = parseArgs(argv);
  if (args === null) {
    process.stderr.write(
      'usage: node scripts/secrets-sweep.mjs --secrets <dir> --root <dir> [--root <dir> ...] [--exclude <dir> ...]\n',
    );
    return 2;
  }
  const result = sweep(args);
  const kinds = new Map();
  for (const s of result.summary) kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1);
  const lines = [
    // first, so that an exclusion is never silent
    ...(result.excluded.length === 0
      ? ['excluded directories: none']
      : result.excluded.map(
          (e) =>
            `EXCLUDED (not scanned): ${e.dir}  (${e.exists ? `${e.files} file(s) skipped` : 'directory not found'})`,
        )),
    `secret files read: ${result.secretFiles}  (${[...kinds].map(([k, n]) => `${k} ${n}`).join(', ') || 'none'})`,
    ...result.summary.map(
      (s) =>
        `  ${s.file}  kind=${s.kind}  needles=${s.needles}  public-addresses-dropped=${s.publicAddresses ?? 0}`,
    ),
    `values searched for: ${result.needles}`,
    `files scanned: ${result.filesScanned}`,
    `files not readable or too large: ${result.unreadable}`,
    `files holding a private value: ${result.filesWithHits.length}`,
    ...result.hits.map((h) => `  HIT ${h.file}  secret=${h.secret}  rule=${h.rule}  encoding=${h.encoding}`),
  ];
  if (result.needles === 0) {
    lines.push('RESULT: nothing to look for in the secrets directory, so the sweep proves nothing (exit 3)');
    process.stdout.write(`${lines.join('\n')}\n`);
    return 3;
  }
  const unclassified = result.summary.filter((s) => s.kind === 'unclassified').length;
  if (unclassified > 0)
    lines.push(
      `note: ${unclassified} secret file(s) are unclassified: the broad rules were used for them, and a hit on one may be a public value`,
    );
  lines.push(result.hits.length === 0 ? 'RESULT: clean' : 'RESULT: FOUND (exit 1)');
  process.stdout.write(`${lines.join('\n')}\n`);
  return result.hits.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
