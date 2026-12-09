// The evidence folder (evidence/) is what the claims of the README and the threat model point to. This checks that it is intact
// (every file is in manifest.json with its size and SHA-256), that git would keep every file of it, that every receipt and bundle
// in it verifies on its own (offline: ids, signatures, hashes, chains), that every link and every cited path resolves, and that
// every transaction recorded in it is listed in its README with an explorer link.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { receiptId, validateReceipt, verifyBundleOffline, verifyRecorderSignature } from '../src/index.js';

const root = resolve(new URL('../../..', import.meta.url).pathname);
const evidence = resolve(root, 'evidence');
const lite = (await import(pathToFileURL(resolve(root, 'scripts/gitignore-lite.mjs')).href)) as {
  listTracked(root: string, dir?: string): string[];
  parseGitignore(text: string): { negated: boolean; dirOnly: boolean; regexp: RegExp }[];
  isIgnored(rules: unknown[], path: string, isDirectory: boolean): boolean;
};

const allFiles = (dir: string, out: string[] = []): string[] => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) allFiles(p, out);
    else if (e.isFile()) out.push(relative(evidence, p).split('\\').join('/'));
  }
  return out.sort();
};
const files = allFiles(evidence).filter((f) => f !== 'manifest.json');
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

describe('the manifest', () => {
  const manifest = JSON.parse(readFileSync(resolve(evidence, 'manifest.json'), 'utf8')) as {
    file: string;
    bytes: number;
    sha256: string;
  }[];

  it('lists every file of the folder, and only those', () => {
    expect(manifest.map((m) => m.file)).toEqual(files);
    expect(new Set(manifest.map((m) => m.file)).size).toBe(manifest.length);
  });

  it('has the size and the SHA-256 of each file as it is now', () => {
    const wrong = manifest
      .filter(
        (m) =>
          statSync(resolve(evidence, m.file)).size !== m.bytes || sha(resolve(evidence, m.file)) !== m.sha256,
      )
      .map((m) => m.file);
    expect(wrong).toEqual([]);
  });

  it('is of the size the plan gives: the files, and their total', () => {
    // 412 files copied from the runs, and six written for this folder: the README, the three summaries, the findings and their
    // transactions; and the seven of the live run of 2026-12-09 (two receipts, four outputs and their README)
    expect(manifest.length).toBe(425);
    expect(manifest.reduce((a, m) => a + m.bytes, 0)).toBeGreaterThan(1_500_000);
    expect(Math.max(...manifest.map((m) => m.bytes))).toBeLessThan(1_000_000); // nothing over 1 MB
  });
});

describe('git keeps the evidence', () => {
  it('would include every file of the folder: the logs and the receipt stores too', () => {
    const tracked = new Set(lite.listTracked(root, 'evidence'));
    const left = [...files, 'manifest.json'].map((f) => `evidence/${f}`).filter((f) => !tracked.has(f));
    expect(left).toEqual([]);
  });

  it('would leave them out without the negations of .gitignore (so the negations are needed and are what keeps them)', () => {
    const text = readFileSync(resolve(root, '.gitignore'), 'utf8')
      .split('\n')
      .filter((l) => !l.startsWith('!evidence'))
      .join('\n');
    const rules = lite.parseGitignore(text);
    const log = files.find((f) => f.endsWith('.log'))!;
    const stored = files.find((f) => /\/data\/receipts\/receipts\.jsonl$/.test(f))!;
    expect(lite.isIgnored(rules, `evidence/${log}`, false)).toBe(true);
    expect(lite.isIgnored(rules, `evidence/${stored}`, false)).toBe(true);
    const withThem = lite.parseGitignore(readFileSync(resolve(root, '.gitignore'), 'utf8'));
    expect(lite.isIgnored(withThem, `evidence/${log}`, false)).toBe(false);
    expect(lite.isIgnored(withThem, `evidence/${stored}`, false)).toBe(false);
  });
});

describe('every receipt and bundle in the folder verifies on its own', () => {
  interface Candidate {
    where: string;
    value: { v: '1' | '2'; id: string; body: unknown; recorderSignature?: string };
  }
  const candidates: Candidate[] = [];
  const asReceipt = (v: unknown): Candidate['value'] | null => {
    if (typeof v !== 'object' || v === null) return null;
    const o = v as Record<string, unknown>;
    if (
      (o['v'] === '1' || o['v'] === '2') &&
      typeof o['id'] === 'string' &&
      typeof o['body'] === 'object' &&
      o['body'] !== null
    )
      return o as unknown as Candidate['value'];
    if (typeof o['receipt'] === 'object' && o['receipt'] !== null) return asReceipt(o['receipt']);
    return null;
  };
  for (const f of files) {
    const text = readFileSync(resolve(evidence, f), 'utf8');
    if (f.endsWith('.json')) {
      try {
        const r = asReceipt(JSON.parse(text));
        if (r) candidates.push({ where: f, value: r });
      } catch {
        // not JSON that matters here
      }
    } else if (f.endsWith('.jsonl')) {
      text.split('\n').forEach((line, i) => {
        if (line.trim() === '') return;
        try {
          const r = asReceipt(JSON.parse(line));
          if (r) candidates.push({ where: `${f}:${i + 1}`, value: r });
        } catch {
          // a line that is not a receipt
        }
      });
    }
  }

  it('finds the receipts (the number is pinned, so a file that goes missing or stops parsing fails)', () => {
    expect(candidates.length).toBe(EXPECTED_RECEIPTS);
  });

  it('each receipt has the id that its body hashes to, and a valid recorder signature where it has one', async () => {
    const bad: string[] = [];
    let signed = 0;
    for (const c of candidates) {
      const r = c.value as never as Parameters<typeof verifyRecorderSignature>[0];
      if (receiptId(c.value.body as never) !== c.value.id) bad.push(`${c.where}: id`);
      const sig = await verifyRecorderSignature(r);
      if (sig.present) signed += 1;
      if (!sig.ok) bad.push(`${c.where}: signature (${sig.detail})`);
    }
    expect(bad).toEqual([]);
    expect(signed).toBeGreaterThan(50);
  });

  // Receipts recorded while version 2 was still being built (2026-12-03), before its schema was frozen (2026-12-04). They are real,
  // signed files and are not edited, so they do not pass the frozen schema; each is named here with what differs and why, and
  // the evidence README says the same. A receipt that is not on this list must pass; one on it must still fail in the way
  // named, so the list cannot go stale. (A replay of one of them stops at `receipt.structure`, before any chain read.)
  const NATIVE_OLDER = {
    why: 'recorded 2026-12-03, before the freeze: a native match with keyOwner in selected, no "via", key fields set',
    problem:
      /^body\.decoded\.(?:matches\[\d+\](?:\.via| a native payment binds no key)|selected(?: has an unknown property keyOwner| is missing owner|\.owner is malformed))/,
  };
  const ATTESTATION_OLDER = {
    why: 'recorded 2026-12-03, before the freeze: maxAgeSeconds and ageSeconds are numbers, the frozen schema has decimal strings',
    problem:
      /^(?:body\.decoded\.attestation\.contextBlock\.ageSeconds is malformed|body\.policy is invalid: policy\.attestationRequirement: maxAgeSeconds is not a decimal string)$/,
  };
  const KNOWN_OLDER_FORMAT: Record<string, { why: string; problem: RegExp }> = {
    'native-rail/native-payments/receipt-ccd-accept.json': NATIVE_OLDER,
    'native-rail/native-payments/receipt-refuse-not-the-wallet.json': NATIVE_OLDER,
    'native-rail/native-payments/data/receipts/receipts.jsonl:2': NATIVE_OLDER,
    'native-rail/native-payments/data/receipts/receipts.jsonl:5': NATIVE_OLDER,
    'native-rail/native-payments/data/receipts/receipts.jsonl:6': NATIVE_OLDER,
    'native-rail/native-payments/data/receipts/receipts.jsonl:7': NATIVE_OLDER,
    'attestation/accept-receipt.json': ATTESTATION_OLDER,
    'attestation/receipts-record/697ed4d1d070d7cdf52c6c615b59d1d7cbbce4efeb7bd175f60cbc9900f9f31f.json':
      ATTESTATION_OLDER,
    'attestation/receipts-record/db10645035ff313ce0a4961824e23fd7bf7350384d70596c872c37e2cfa8e2b0.json':
      ATTESTATION_OLDER,
    'attestation/receipts-require/23f9271655a5cbdf12a5d3873e9810e5650f4e2a104cf60accf2e48a567d9581.json':
      ATTESTATION_OLDER,
    'attestation/receipts-require/26d92359965e7005af3018064d71b1f15be30d0909d16b59cd214de95a94d69b.json':
      ATTESTATION_OLDER,
    'attestation/receipts-require/53dc17f4088637024ddbda3d86bd9fa6da976babc9fb173fce69294d775e00e7.json':
      ATTESTATION_OLDER,
    'attestation/receipts-require/7e94a1123d04b53eab7fff4fe0dd520e4068ef2428fe517fca639c74a9cd9b1e.json':
      ATTESTATION_OLDER,
    'attestation/receipts-require/8eed010ba860172fa7a7dcd761c5e2ecf447249b58120ccbb6ec040c45fe5557.json':
      ATTESTATION_OLDER,
    'attestation/verdicts/record-country-excludes-receipt.json': ATTESTATION_OLDER,
    'attestation/verdicts/require-country-excludes-receipt.json': ATTESTATION_OLDER,
    'attestation/verdicts/require-max-age-60-receipt.json': ATTESTATION_OLDER,
    'attestation/verdicts/require-valid-control-receipt.json': ATTESTATION_OLDER,
  };

  it('every receipt validates against the current schema, except the ones known to be in an older format, each with its reason', () => {
    const unexpected: string[] = [];
    const stale: string[] = [];
    const seen = new Set<string>();
    for (const c of candidates) {
      const problems = validateReceipt(c.value);
      const known = KNOWN_OLDER_FORMAT[c.where];
      if (known === undefined) {
        if (problems.length > 0) unexpected.push(`${c.where}: ${problems.slice(0, 3).join('; ')}`);
        continue;
      }
      seen.add(c.where);
      if (problems.length === 0) stale.push(`${c.where}: now passes, take it off the list`);
      const other = problems.filter((p) => !known.problem.test(p));
      if (other.length > 0)
        unexpected.push(`${c.where}: a problem other than the one named: ${other.join('; ')}`);
    }
    expect(unexpected).toEqual([]);
    expect(stale).toEqual([]);
    // every file on the list was found (so a file that is renamed or removed leaves the list stale and fails here)
    expect(Object.keys(KNOWN_OLDER_FORMAT).filter((w) => !seen.has(w))).toEqual([]);
    expect(Object.keys(KNOWN_OLDER_FORMAT)).toHaveLength(18);
    for (const k of Object.values(KNOWN_OLDER_FORMAT)) expect(k.why.length).toBeGreaterThan(20);
  });

  it('the receipts of the live run and the current native example are in the current format', () => {
    for (const where of [
      'live-run-2026-12-09/live-payment-receipt.json',
      'live-run-2026-12-09/live-refusal-receipt.json',
      'native-rail/native-payments/receipt-eudemo-accept.json',
    ]) {
      const c = candidates.find((x) => x.where === where);
      expect(c, where).toBeDefined();
      expect(validateReceipt(c!.value), where).toEqual([]);
    }
  });

  it('the older-format receipts still have the id their body hashes to (the list is about the format, not about tampering)', () => {
    for (const where of Object.keys(KNOWN_OLDER_FORMAT)) {
      const c = candidates.find((x) => x.where === where);
      expect(c, where).toBeDefined();
      expect(receiptId(c!.value.body as never), where).toBe(c!.value.id);
    }
  });

  it('the dispute bundle verifies offline and the tampered one does not', async () => {
    const ok = await verifyBundleOffline(
      JSON.parse(readFileSync(resolve(evidence, 'receipt-log-and-bundles/bundle-9806.json'), 'utf8')),
    );
    expect(ok.ok).toBe(true);
    const bad = await verifyBundleOffline(
      JSON.parse(
        readFileSync(resolve(evidence, 'receipt-log-and-bundles/bundle-9806-tampered.json'), 'utf8'),
      ),
    );
    expect(bad.ok).toBe(false);
  });
});

describe('links and citations', () => {
  const markdown = files.filter((f) => f.endsWith('.md'));

  it('every relative link of the markdown files of the folder points at a file or a folder that exists', () => {
    const broken: string[] = [];
    for (const f of markdown) {
      const text = readFileSync(resolve(evidence, f), 'utf8');
      for (const m of text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        const target = m[1]!;
        if (/^[a-z]+:/.test(target)) continue;
        const path = resolve(evidence, f, '..', target);
        if (!existsSync(path)) broken.push(`${f}: ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it('every evidence/ path that the README, the threat model and the sources cite exists (a pattern matches at least one file)', () => {
    const sources = ['README.md', 'spec/threat-model.md', 'packages/core/scripts/generate-log-vectors.ts'];
    const missing: string[] = [];
    for (const s of sources) {
      const text = readFileSync(resolve(root, s), 'utf8');
      for (const m of text.matchAll(/`?(evidence\/[A-Za-z0-9._\-/*]+)/g)) {
        const cited = m[1]!.replace(/[.,;:]+$/, '');
        if (cited.includes('*')) {
          const re = new RegExp(`^${cited.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}`);
          if (!files.some((f) => re.test(`evidence/${f}`))) missing.push(`${s}: ${cited}`);
        } else if (!existsSync(resolve(root, cited))) missing.push(`${s}: ${cited}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every transaction recorded in a file of the folder is in the README with a link, and the links have the right form', () => {
    const readme = readFileSync(resolve(evidence, 'README.md'), 'utf8');
    const found = new Set<string>();
    const patterns = [
      /"(?:transaction|credentialTransaction|txHash)"\s*:\s*"(0x[0-9a-f]{64}|[0-9a-f]{64})"/g,
      /"hash"\s*:\s*"(0x[0-9a-f]{64})"\s*,\s*"status"/g,
      /"stage":"sent","transaction":"(0x[0-9a-f]{64})"/g,
      /credential transaction ([0-9a-f]{64})/g,
      /SENT: transaction ([0-9a-f]{64})/g,
      /"transactionHash"\s*:\s*"(0x[0-9a-f]{64}|[0-9a-f]{64})"/g,
    ];
    for (const f of files) {
      if (
        f.startsWith('mutations/') ||
        f.startsWith('test-runs/') ||
        f === 'README.md' ||
        f.startsWith('foundations/')
      )
        continue;
      const text = readFileSync(resolve(evidence, f), 'utf8');
      for (const p of patterns) for (const m of text.matchAll(p)) found.add(m[1]!);
    }
    const unlisted = [...found].filter((h) => !readme.includes(h));
    expect(unlisted).toEqual([]);
    for (const m of readme.matchAll(/\[`(0x[0-9a-f]{64})`\]\(([^)]+)\)/g))
      expect(m[2], m[1]).toBe(`https://sepolia.basescan.org/tx/${m[1]}`);
    // a Concordium transaction links to CCDExplorer as a path: https://ccdexplorer.io/testnet/transaction/<hash>
    const concordiumLinks = [...readme.matchAll(/\[`([0-9a-f]{64})`\]\(([^)]+)\)/g)];
    for (const m of concordiumLinks)
      expect(m[2], m[1]).toBe(`https://ccdexplorer.io/testnet/transaction/${m[1]}`);
    // 31 before the live run of 2026-12-09, and its three (bind, register, revoke)
    expect(concordiumLinks).toHaveLength(31 + 3);
    expect(found.size).toBeGreaterThan(40);
  });

  it('every CCDExplorer link in the repository is exactly the path form, and the subdomain form appears nowhere', () => {
    const texts = [
      ...files
        .filter((f) => f.endsWith('.md'))
        .map((f) => [`evidence/${f}`, readFileSync(resolve(evidence, f), 'utf8')] as const),
      ['README.md', readFileSync(resolve(root, 'README.md'), 'utf8')] as const,
      ['spec/threat-model.md', readFileSync(resolve(root, 'spec/threat-model.md'), 'utf8')] as const,
    ];
    const wrong: string[] = [];
    let exact = 0;
    for (const [name, text] of texts) {
      for (const m of text.matchAll(/https?:\/\/[A-Za-z0-9.-]*ccdexplorer\.io[^\s)`'"]*/g)) {
        if (/^https:\/\/ccdexplorer\.io\/(testnet|mainnet)\/transaction\/[0-9a-f]{64}$/.test(m[0]))
          exact += 1;
        // the two forms written as templates in prose, with <hash>
        else if (/^https:\/\/ccdexplorer\.io\/(testnet|mainnet)\/transaction\/<hash>$/.test(m[0])) continue;
        else wrong.push(`${name}: ${m[0]}`);
      }
      expect(text, name).not.toMatch(/\/\/[a-z0-9-]+\.ccdexplorer\.io/);
    }
    expect(wrong).toEqual([]);
    // the evidence README's 31 and 16 before the live run, its three rows for it and the three of the live run's own README, and the
    // seven of the root README: the badge, the three of its claims table and the three of the steps of the live run
    expect(exact).toBe(31 + 16 + 3 + 3 + 7);
  });

  it('the form check can fail: a subdomain link, a link without a hash, and a mainnet link for a testnet transaction are not the form', () => {
    const exactForm = /^https:\/\/ccdexplorer\.io\/testnet\/transaction\/[0-9a-f]{64}$/;
    const hash = 'a'.repeat(64);
    expect(exactForm.test(`https://ccdexplorer.io/testnet/transaction/${hash}`)).toBe(true);
    expect(exactForm.test(`https://testnet.ccdexplorer.io/transaction/${hash}`)).toBe(false);
    expect(exactForm.test('https://ccdexplorer.io/testnet/transaction/')).toBe(false);
    expect(exactForm.test(`https://ccdexplorer.io/mainnet/transaction/${hash}`)).toBe(false);
  });
});

// pinned after the first run (see the test above)
const EXPECTED_RECEIPTS = 143; // 141, and the two of the live run of 2026-12-09
