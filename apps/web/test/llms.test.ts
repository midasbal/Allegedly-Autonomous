import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import generated from '../src/lib/docs/facts.generated.json';
import { INTRODUCTION, NAV_ITEMS } from '../src/lib/docs/nav';
import { GITHUB_URL, REPO_FILE_BASE, REPO_TREE_BASE, SITE_URL } from '../src/lib/site';

// llms.txt (the convention: a title, a one-paragraph summary, then sections of links with one line each) and SECURITY.md, at the root.
const web = fileURLToPath(new URL('..', import.meta.url));
const repo = resolve(web, '../..');
const read = (p: string) => readFileSync(join(repo, p), 'utf8');
const DASH = String.fromCharCode(0x2014);
const facts = generated;
const fmt = (n: number) => n.toLocaleString('en-US');
const llms = read('llms.txt');
const lines = llms.split('\n');

/** The text between a section's heading and the next heading. */
const section = (title: string): string[] => {
  const at = lines.indexOf(`## ${title}`);
  expect(at, title).toBeGreaterThan(0);
  const rest = lines.slice(at + 1);
  const next = rest.findIndex((l) => l.startsWith('## '));
  return next === -1 ? rest : rest.slice(0, next);
};
const slugs = new Set(NAV_ITEMS.filter((n) => n.slug !== INTRODUCTION).map((n) => n.slug));

/** Every link of a text as [text, address]. */
const linksIn = (text: string): [string, string][] =>
  [...text.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)].map((m) => [m[1] ?? '', m[2] ?? '']);

/** Whether an address is a page of the site, or a file or folder of this repository on GitHub, and whether it exists. */
function resolves(address: string): boolean {
  if (address.startsWith(SITE_URL)) {
    const path = address.slice(SITE_URL.length).split('?')[0] ?? '';
    return (
      path === '/app' ||
      path === '/app/verify' ||
      path === '/docs' ||
      (path.startsWith('/docs/') && slugs.has(path.slice(6)))
    );
  }
  for (const base of [REPO_FILE_BASE, REPO_TREE_BASE]) {
    if (address.startsWith(`${base}/`)) {
      const path = address.slice(base.length + 1).split('#')[0] ?? '';
      const full = join(repo, path);
      // a /tree/ address is a folder, a /blob/ address is a file
      return existsSync(full) && statSync(full).isDirectory() === (base === REPO_TREE_BASE);
    }
  }
  return false;
}

describe('llms.txt follows the convention, and is plain and short', () => {
  it('has a title, a one-paragraph summary in a block quote, and sections of links', () => {
    expect(lines[0]).toBe('# Allegedly Autonomous');
    expect(lines[1]).toBe('');
    expect(lines[2]?.startsWith('> ')).toBe(true);
    expect(lines[3]).toBe('');
    const sections = lines.filter((l) => l.startsWith('## '));
    expect(sections).toEqual([
      '## What is live',
      '## Verify a receipt in one command',
      '## Key files',
      '## Numbers',
      '## Optional',
    ]);
    // the convention's own line shape for a link: "- [name](address): what it is"
    for (const title of ['What is live', 'Key files', 'Optional'])
      for (const l of section(title).filter((x) => x.startsWith('- ')))
        expect(l, l).toMatch(/^- \[[^\]]+\]\(https:\/\/[^)\s]+\): .+$/);
    expect(llms.endsWith('\n')).toBe(true);
  });

  it('is short and plain: no em dash, no exclamation mark, under 70 lines', () => {
    expect(llms.includes(DASH)).toBe(false);
    expect(llms.replace(/`[^`]*`/g, '')).not.toMatch(/[A-Za-z0-9)]!(?:\s|$)/);
    expect(lines.length).toBeLessThan(70);
    expect(lines[2]?.length).toBeGreaterThan(200);
    expect(lines[2]?.length).toBeLessThan(900);
  });

  it('says what the project is, and what it is not', () => {
    const summary = lines[2] ?? '';
    for (const part of [
      "ties an AI agent's payment key to an owner on Concordium",
      'CIS-8',
      'CIS-8004',
      'receipt that anyone can replay',
      'not enforcement',
      'not proof that a payment settled',
      'testnet identity is self-asserted',
      'MIT licence',
    ])
      expect(summary, part).toContain(part);
  });
});

describe('every link of llms.txt resolves', () => {
  const links = linksIn(llms);

  it('points at the site only at pages that exist, and at the repository only at files and folders that exist', () => {
    expect(links.length).toBeGreaterThanOrEqual(15);
    for (const [text, address] of links) {
      expect(address.startsWith('https://'), address).toBe(true);
      expect(resolves(address), `${text}: ${address}`).toBe(true);
    }
    expect(llms).not.toMatch(/\]\((?!https:\/\/)/);
  });

  it('lists the pages of the site and the key files the brief names', () => {
    const addresses = links.map(([, a]) => a);
    for (const path of ['/app', '/app/verify', '/docs']) expect(addresses).toContain(`${SITE_URL}${path}`);
    for (const file of [
      'README.md',
      'spec/threat-model.md',
      'spec/receipt-v2.schema.json',
      'evidence/README.md',
      'evidence/test-runs/summary.md',
      'evidence/live-run-2026-12-09/README.md',
      'SECURITY.md',
      'LICENSE',
    ])
      expect(addresses, file).toContain(`${REPO_FILE_BASE}/${file}`);
    for (const dir of [
      'packages/core',
      'packages/cli',
      'packages/gate',
      'packages/binding',
      'packages/mcp',
      'apps/web',
      'apps/demo',
    ])
      expect(addresses, dir).toContain(`${REPO_TREE_BASE}/${dir}`);
    expect(GITHUB_URL).toBe('https://github.com/midasbal/Allegedly-Autonomous');
  });

  it('has the docs page count as the docs have it', () => {
    expect(llms).toContain(`${NAV_ITEMS.length} pages for users and developers`);
  });
});

describe('the one-command check is the README’s, and its output is the recorded one', () => {
  it('has the commands of the README’s block, in order', () => {
    const commands = [
      'corepack enable',
      'pnpm install --frozen-lockfile',
      'pnpm build',
      'pnpm allegedly replay evidence/live-run-2026-12-09/live-payment-receipt.json --evm-rpc https://sepolia.base.org',
    ];
    const block = section('Verify a receipt in one command');
    const fenced = block.slice(block.indexOf('```') + 1, block.lastIndexOf('```'));
    expect(fenced).toEqual(commands);
    expect(read('README.md')).toContain(commands.join('\n'));
    expect(existsSync(join(repo, 'evidence/live-run-2026-12-09/live-payment-receipt.json'))).toBe(true);
    const out = read('evidence/live-run-2026-12-09/live-payment-replay-online.txt');
    expect(out).toContain('result: PASS');
    const t = facts.evidence.liveReplay;
    expect(llms).toContain(`${t.pass} checks pass and ${t.skip} is informational`);
    expect(out.split('\n').filter((l) => /^\s+PASS /.test(l))).toHaveLength(t.pass);
    expect(out.split('\n').filter((l) => /^\s+SKIP /.test(l))).toHaveLength(t.skip);
  });
});

describe('every number of llms.txt is the facts’', () => {
  const e = facts.evidence;
  const t = facts.tests;

  it('gives the numbers of the facts snapshot, each as the snapshot has it', () => {
    const numbers = section('Numbers').join('\n');
    expect(numbers).toContain(
      `Tests in the final full run (${t.date}): ${fmt(t.total)}, of which ${fmt(t.passed)} passed, ${t.failed} failed and ${t.skipped} skipped, in ${t.files} test files`,
    );
    expect(numbers).toContain(
      `Receipts in the evidence folder: ${e.receipts}, of which ${e.olderFormat.length} are in formats from before the version 2 freeze`,
    );
    expect(numbers).toContain(
      `Recorded transactions: ${e.transactions.baseSepolia + e.transactions.concordiumTestnet} (${e.transactions.baseSepolia} on Base Sepolia, ${e.transactions.concordiumTestnet} on Concordium testnet)`,
    );
    expect(numbers).toContain(
      `Files in the evidence folder: ${e.files}, each in a manifest with its SHA-256`,
    );
    expect(numbers).toContain(
      `Checks in a replay of the live payment receipt: ${e.liveReplay.pass + e.liveReplay.skip + e.liveReplay.warn + e.liveReplay.fail} (${e.liveReplay.pass} pass, ${e.liveReplay.skip} skip)`,
    );
    expect(numbers).toContain(
      `Numbered invariants in the threat model: ${facts.threatModel.invariants}, over ${facts.threatModel.actors} actors`,
    );
    expect(numbers).toContain(
      `Receipt version 2: frozen ${facts.receiptFormat.frozen}, ${facts.receiptFormat.vectors} test vectors`,
    );
    expect(numbers).toContain(
      `Command line commands: ${facts.cli.commands.length}; MCP tools: ${facts.mcp.tools.length}`,
    );
  });

  it('states no other count of these things anywhere in the file', () => {
    const allowed: Record<string, number[]> = {
      tests: [t.total],
      'test files': [t.files],
      receipts: [e.receipts],
      invariants: [facts.threatModel.invariants],
      actors: [facts.threatModel.actors],
      commands: [facts.cli.commands.length],
      tools: [facts.mcp.tools.length],
      'test vectors': [facts.receiptFormat.vectors],
      pages: [NAV_ITEMS.length],
      transactions: [e.transactions.baseSepolia + e.transactions.concordiumTestnet],
      files: [e.files],
      checks: [
        e.liveReplay.pass + e.liveReplay.skip + e.liveReplay.warn + e.liveReplay.fail,
        e.liveReplay.pass,
      ],
    };
    const text = llms
      .replace(/```[\s\S]*?```/g, '')
      .replace(/`[^`]*`/g, '')
      .replace(/\(https?:[^)]*\)/g, '');
    for (const [noun, numbers] of Object.entries(allowed))
      for (const m of text.matchAll(new RegExp(`(\\d[\\d,]*) ${noun}\\b`, 'g'))) {
        const n = Number((m[1] ?? '').replace(/,/g, ''));
        expect(numbers, `"${m[0]}"`).toContain(n);
      }
  });

  it('can fail: a changed number is not accepted', () => {
    const wrong = llms.replace(`${e.receipts}, of which`, `${e.receipts + 1}, of which`);
    expect(wrong).not.toContain(`Receipts in the evidence folder: ${e.receipts}, of which`);
    expect(wrong).toContain(`${e.receipts + 1}, of which`);
  });
});

describe('SECURITY.md', () => {
  const doc = read('SECURITY.md');

  it('says what this is, the scope, how to report privately, what to include and what happens after', () => {
    expect(doc.startsWith('# Security policy\n')).toBe(true);
    for (const heading of [
      'What this is',
      'Scope',
      'How to report',
      'What to include',
      'What happens after a report',
      'Known limits',
    ])
      expect(doc, heading).toContain(`\n## ${heading}\n`);
    for (const part of [
      'a testnet prototype',
      '**no bug bounty**',
      '**This repository**',
      '**The public service**',
      '**The site**',
      "GitHub's private vulnerability reporting",
      '**Security** tab',
      '**Report a vulnerability**',
      'a public issue is not the place for one',
      '**no response-time guarantee**',
    ])
      expect(doc, part).toContain(part);
  });

  it('makes no promise the author cannot keep: no time limit, no bounty, no legal assurance, no guaranteed fix date', () => {
    expect(doc).not.toMatch(/within \d+ (?:hours?|days?|weeks?)/i);
    expect(doc).not.toMatch(/guarantee(?:s|d)? (?:a )?(?:fix|reply|response)(?! time)/i);
    expect(doc).not.toMatch(/safe harbou?r|will not (?:sue|pursue)|legal protection/i);
    expect(doc).toContain('no promise of a fix by a date');
    expect(doc).toContain('and no bounty');
  });

  it('links to the threat model and the two docs pages, and every link resolves', () => {
    const links = linksIn(doc);
    const addresses = links.map(([, a]) => a);
    expect(addresses).toContain('spec/threat-model.md');
    expect(addresses).toContain(`${SITE_URL}/docs/threat-model`);
    expect(addresses).toContain(`${SITE_URL}/docs/safety-and-limits`);
    for (const [text, address] of links) {
      if (address.startsWith('https://')) expect(resolves(address), `${text}: ${address}`).toBe(true);
      else expect(existsSync(join(repo, address)), address).toBe(true);
    }
    expect(doc.includes(DASH)).toBe(false);
    expect(doc.replace(/`[^`]*`/g, '')).not.toMatch(/[A-Za-z0-9)]!(?:\s|$)/);
  });
});
