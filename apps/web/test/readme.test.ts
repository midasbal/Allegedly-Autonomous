import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import generated from '../src/lib/docs/facts.generated.json';
import { INTRODUCTION, NAV_ITEMS } from '../src/lib/docs/nav';
import { MAINNET_SENTENCE, SITE_URL } from '../src/lib/site';

// The README is part of the proof: its numbers are the facts snapshot's, every link and anchor resolves, the excerpts of outputs are
// lines of the recorded files, the versions are the ones the workspace pins, and the logo kit is what its README says it is.
const web = fileURLToPath(new URL('..', import.meta.url));
const repo = resolve(web, '../..');
const read = (p: string) => readFileSync(join(repo, p), 'utf8');
const readme = read('README.md');
const DASH = String.fromCharCode(0x2014);
const facts = generated;
const fmt = (n: number) => n.toLocaleString('en-US');

/** The text outside fenced code blocks (the prose, tables and lists). */
const prose = (text: string): string => {
  let fenced = false;
  return text
    .split('\n')
    .filter((line) => {
      if (/^\s*```/.test(line)) {
        fenced = !fenced;
        return false;
      }
      return !fenced;
    })
    .join('\n');
};
/** The fenced code blocks: [info string, lines]. */
const fences = (text: string): { info: string; lines: string[] }[] => {
  const out: { info: string; lines: string[] }[] = [];
  let current: { info: string; lines: string[] } | null = null;
  for (const line of text.split('\n')) {
    const open = /^\s*```(.*)$/.exec(line);
    if (open) {
      if (current) {
        out.push(current);
        current = null;
      } else current = { info: (open[1] ?? '').trim(), lines: [] };
    } else if (current) current.lines.push(line);
  }
  return out;
};
const front = (() => {
  const at = readme.indexOf('\n## Reference\n');
  expect(at).toBeGreaterThan(0);
  return readme.slice(0, at);
})();
const frontProse = prose(front);

/** GitHub's anchor of a heading: lower case, punctuation removed, spaces as hyphens, repeats numbered. */
const anchors = (() => {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  for (const line of prose(readme).split('\n')) {
    const h = /^#{1,6}\s+(.*?)\s*$/.exec(line);
    if (h) {
      const base = (h[1] ?? '')
        .replace(/`/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .trim()
        .replace(/\s/g, '-');
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      out.add(n === 0 ? base : `${base}-${n}`);
    }
    for (const m of line.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) out.add(m[1] ?? '');
  }
  return out;
})();

const linksOf = (text: string): string[] => {
  const body = prose(text);
  return [
    ...[...body.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1] ?? ''),
    ...[...body.matchAll(/href="([^"]+)"/g)].map((m) => m[1] ?? ''),
  ];
};

describe('the README opens and closes as planned', () => {
  it('has the banner spot as its first line, once, and the video spot once, with its text', () => {
    expect(readme.split('\n')[0]).toBe('<!-- BANNER -->');
    expect(readme.split('\n').filter((l) => l.includes('<!-- BANNER -->'))).toHaveLength(1);
    const video = readme.split('\n').filter((l) => l.includes('<!-- VIDEO_URL -->'));
    expect(video).toHaveLength(1);
    expect(video[0]).toContain('Demo video (link added at submission)');
    expect(video[0]?.trim().startsWith('<!-- VIDEO_URL -->')).toBe(true);
  });

  it('has the sections of the plan, in order', () => {
    const order = [
      '## For reviewers',
      '## The problem',
      '## How it works: the live run of 9 December 2026',
      '## What a receipt proves, and what it does not',
      '## Verify it yourself',
      '## Architecture',
      '## The numbers',
      '## Evidence, the threat model and the known limits',
      '## Build from source and run locally',
      '## Repository layout',
      '## Reference',
      '## Hackathon rules and disclosure',
    ];
    let from = 0;
    for (const heading of order) {
      const at = readme.indexOf(`\n${heading}\n`, from);
      expect(at, heading).toBeGreaterThan(from > 0 ? from - 1 : -1);
      from = at + 1;
    }
    for (const heading of [
      '### Check a receipt in one command',
      '### Claims and where to check them',
      '### Limits to know about',
      '### Mainnet, read only',
    ])
      expect(readme, heading).toContain(`\n${heading}\n`);
  });

  it('states the first commit, the AI disclosure, the keys statement and the licence as given', () => {
    expect(readme).toContain('**First commit:** `b54eeaf`, 2026-12-02 01:20:25 +0300.');
    expect(readme).toContain("`git log --reverse --format='%h %ad' --date=iso | head -1`");
    expect(readme).toContain('**Existing product on another chain:** none.');
    expect(readme).toContain(
      'Parts of the code were written with AI coding assistants and reviewed by the author.',
    );
    expect(readme).toContain('**Keys in this repository:** none.');
    expect(readme).toContain('MIT, Copyright (c) 2026 Taylan Bal.');
    expect(read('LICENSE')).toContain('Copyright (c) 2026 Taylan Bal');
    // where the repository's own reflog is there to read, it agrees with the first commit
    const reflog = join(repo, '.git/logs/HEAD');
    if (existsSync(reflog)) {
      const first = readFileSync(reflog, 'utf8').split('\n')[0] ?? '';
      expect(first).toContain('b54eeaf');
      expect(first).toMatch(/ 1796163625 \+0300\t/);
    }
  });
});

describe('the style', () => {
  it('has no em dash, no exclamation mark in the prose, and no CI badge', () => {
    expect(readme.includes(DASH)).toBe(false);
    const noImages = prose(readme).replace(/!\[/g, '[');
    expect(noImages.replace(/`[^`]*`/g, '')).not.toMatch(/[A-Za-z0-9)\]]!(?:\s|$)/);
    expect(readme).not.toMatch(/actions\/workflows|github\/workflow|circleci|travis/i);
  });

  it('has none of the statements the earlier README had gone stale on', () => {
    expect(readme).not.toMatch(/placeholder for the owner/i);
    expect(readme).not.toMatch(/there is no mainnet deployment/i);
    // the site's footer and tooltip say "Mainnet is read only": the README says it, with the sentence behind it
    expect(readme).toContain('**Mainnet is read only.** The app and demo run on Concordium testnet.');
    expect(readme).not.toMatch(/What exists today is/);
    // the mainnet sentence, as the site says it
    expect(readme).toContain(MAINNET_SENTENCE);
    // apps/web is the site
    expect(readme).toMatch(/`apps\/web`\s*\|\s*The site:/);
  });

  it('uses Mermaid for the diagrams, in forms GitHub renders', () => {
    const blocks = fences(readme).filter((b) => b.info === 'mermaid');
    expect(blocks).toHaveLength(4);
    for (const block of blocks) {
      const first = block.lines[0]?.trim() ?? '';
      expect(first === 'sequenceDiagram' || first.startsWith('flowchart '), first).toBe(true);
      expect(block.lines.join('\n')).not.toMatch(/[;#]/);
      if (first === 'sequenceDiagram') {
        const declared = new Set(
          block.lines.map((l) => /^\s*participant (\w+)/.exec(l)?.[1]).filter(Boolean),
        );
        for (const line of block.lines) {
          const m = /^\s*(\w+)\s*(?:->>|-->>)\s*(\w+)\s*:/.exec(line);
          if (m) {
            expect(declared.has(m[1]), `${m[1]} in ${line}`).toBe(true);
            expect(declared.has(m[2]), `${m[2]} in ${line}`).toBe(true);
          }
        }
      } else {
        const opens = block.lines.filter((l) => /^\s*subgraph\b/.test(l)).length;
        const ends = block.lines.filter((l) => /^\s*end\s*$/.test(l)).length;
        expect(opens).toBe(ends);
      }
    }
  });

  it('keeps every collapsed block closed, with a summary', () => {
    const opens = (readme.match(/<details>/g) ?? []).length;
    expect(opens).toBeGreaterThan(15);
    expect((readme.match(/<\/details>/g) ?? []).length).toBe(opens);
    expect((readme.match(/<summary>/g) ?? []).length).toBe(opens);
  });
});

describe('the numbers are the facts', () => {
  const t = facts.tests;
  const e = facts.evidence;

  it('gives the final test run, the receipts, the transactions, the files and the replay as the snapshot has them', () => {
    expect(t.date).toBe('2026-12-09');
    expect(front).toContain(
      `${fmt(t.total)}: ${fmt(t.passed)} passed, ${t.failed} failed, ${t.skipped} skipped, in ${t.files} test files`,
    );
    expect(front).toContain(
      `${fmt(t.total)} tests on ${t.date}: ${fmt(t.passed)} passed, ${t.failed} failed, ${t.skipped} skipped`,
    );
    expect(front).toContain(`${t.files} test files`);
    expect(front).toContain(`${e.receipts} receipts`);
    expect(front).toContain(
      `${e.transactions.baseSepolia + e.transactions.concordiumTestnet}: ${e.transactions.baseSepolia} on Base Sepolia, ${e.transactions.concordiumTestnet} on Concordium testnet`,
    );
    expect(front).toContain(`${e.files}, each in the manifest with its SHA-256`);
    expect(front).toContain(
      `${e.liveReplay.pass + e.liveReplay.skip + e.liveReplay.warn + e.liveReplay.fail}: ${e.liveReplay.pass} pass, ${e.liveReplay.skip} skip`,
    );
    expect(front).toContain(`${facts.threatModel.invariants}, over ${facts.threatModel.actors} actors`);
    expect(front).toContain(`${facts.threatModel.actors} actors (`);
    expect(front).toContain(`${facts.receiptFormat.vectors} test vectors`);
    expect(front).toContain(`${facts.receiptFormat.verdictReasons.length} verdict reasons`);
    expect(front).toContain(`(${facts.cli.commands.length} commands)`);
    expect(front).toContain(`an MCP server (${facts.mcp.tools.length} tools)`);
    expect(front).toContain(`${e.olderFormat.length} of the ${e.receipts} receipts are in older formats`);
    expect(front).toContain(`${e.olderFormat.length} of them in formats from before the freeze`);
  });

  it('does not state any other count of these things in the prose of the front part', () => {
    const allowed: Record<string, number[]> = {
      tests: [t.total],
      'test files': [t.files],
      receipts: [e.receipts],
      invariants: [facts.threatModel.invariants],
      actors: [facts.threatModel.actors],
      commands: [facts.cli.commands.length],
      tools: [facts.mcp.tools.length],
      'test vectors': [facts.receiptFormat.vectors],
      vectors: [facts.receiptFormat.vectors],
      'verdict reasons': [facts.receiptFormat.verdictReasons.length],
    };
    const text = frontProse.replace(/`[^`]*`/g, '').replace(/\(https?:[^)]*\)/g, '');
    for (const [noun, numbers] of Object.entries(allowed))
      for (const m of text.matchAll(new RegExp(`(\\d[\\d,]*) ${noun}\\b`, 'g'))) {
        const n = Number((m[1] ?? '').replace(/,/g, ''));
        // "18 of the 143 receipts" and "18 of them" are the older-format count, which is also a fact
        if (noun === 'receipts' && n === e.olderFormat.length) continue;
        expect(numbers, `"${m[0]}"`).toContain(n);
      }
  });

  it('has badges that say the same: the tests, the freeze date, and the registries', () => {
    const badge = /\(https:\/\/img\.shields\.io\/badge\/tests-(.+?)-8FB98B\?/.exec(readme)?.[1] ?? '';
    expect(decodeURIComponent(badge)).toBe(`${fmt(t.passed)} passed, ${t.skipped} skipped`);
    // the badge's alt text says it too
    expect(readme).toContain(`[![Tests: ${fmt(t.passed)} passed, ${t.skipped} skipped]`);
    const freeze = /badge\/receipt%20v2-frozen%20([^?-]+(?:--[^?-]+)*)-/.exec(readme)?.[1] ?? '';
    expect(freeze.replace(/--/g, '-')).toBe(facts.receiptFormat.frozen);
    for (const net of facts.networks) {
      if (net.name === 'testnet') {
        expect(front).toContain(`\`${net.keyRegistry.index},${net.keyRegistry.subindex}\``);
        expect(front).toContain(`\`${net.agentRegistry.index},${net.agentRegistry.subindex}\``);
      } else {
        expect(front).toContain(`\`${net.keyRegistry.index}\` and \`${net.agentRegistry.index}\` on mainnet`);
      }
    }
    expect(front).toContain(facts.receiptFormat.schemaSha256);
    expect(read('spec/receipt-v2.schema.sha256')).toContain(facts.receiptFormat.schemaSha256);
    for (const net of facts.networks[0] ? [facts.networks[0]] : []) {
      expect(front).toContain(`\`${net.trustedKeyModules[0]?.slice(0, 8)}…\``);
      expect(front).toContain(`\`${net.trustedAgentModules[0]?.slice(0, 8)}…\``);
    }
  });

  it('gives the sponsor limits as the code’s defaults, and says the running service reports its own', () => {
    const d = facts.service.sponsoredPerDay;
    expect(front).toContain(
      `The code's defaults are ${d.account}, ${d.client} and ${d.global} a rolling day`,
    );
    expect(front).toContain('the running service reports its own in `GET /sponsor/info`');
  });

  it('lists every command and tool of the facts in the layout and the MCP table', () => {
    for (const c of facts.cli.commands) expect(front, c.name).toContain(`\`${c.name}\``);
    for (const tool of facts.mcp.tools) expect(front, tool).toContain(`\`${tool}\``);
  });
});

describe('every link and anchor resolves', () => {
  const links = linksOf(readme);

  it('has links', () => {
    expect(links.length).toBeGreaterThan(60);
  });

  it('points into the repository at files and folders that exist', () => {
    for (const link of links) {
      if (/^(https?:|mailto:|#)/.test(link)) continue;
      expect(link.startsWith('/'), `a site-relative link: ${link}`).toBe(false);
      const path = link.split('#')[0]?.split('?')[0] ?? '';
      expect(existsSync(join(repo, path)), link).toBe(true);
      const fragment = link.split('#')[1];
      if (fragment !== undefined && path.endsWith('.md')) {
        // an anchor into another markdown file: its headings are not computed here, only that the file is there
        expect(fragment.length).toBeGreaterThan(0);
      }
    }
  });

  it('points at anchors of this page that exist', () => {
    for (const link of links.filter((l) => l.startsWith('#')))
      expect(anchors.has(link.slice(1)), link).toBe(true);
    expect(links.filter((l) => l.startsWith('#')).length).toBeGreaterThan(10);
  });

  it('points at the site only with SITE_URL, and only at pages that exist', () => {
    const slugs = new Set(NAV_ITEMS.filter((n) => n.slug !== INTRODUCTION).map((n) => n.slug));
    for (const link of links.filter((l) => l.includes('vercel.app'))) {
      expect(link.startsWith(SITE_URL), link).toBe(true);
      const path = link.slice(SITE_URL.length).split('?')[0] ?? '';
      const ok =
        path === '/app' ||
        path === '/app/verify' ||
        path === '/docs' ||
        (path.startsWith('/docs/') && slugs.has(path.slice(6)));
      expect(ok, link).toBe(true);
    }
    expect(readme.match(/vercel\.app/g)?.length ?? 0).toBeGreaterThan(10);
  });

  it('points at other hosts only for badges and explorers, and every transaction is one the live run recorded', () => {
    const run = read('evidence/live-run-2026-12-09/README.md');
    for (const link of links.filter((l) => /^https?:/.test(l) && !l.startsWith(SITE_URL))) {
      const url = new URL(link);
      expect(['img.shields.io', 'ccdexplorer.io', 'sepolia.basescan.org'], link).toContain(url.hostname);
      if (url.hostname === 'ccdexplorer.io') {
        expect(url.pathname, link).toMatch(/^\/testnet\/transaction\/[0-9a-f]{64}$/);
        expect(run, link).toContain(url.pathname.slice(-64));
      }
      if (url.hostname === 'sepolia.basescan.org') {
        expect(url.pathname, link).toMatch(/^\/tx\/0x[0-9a-f]{64}$/);
        expect(run, link).toContain(url.pathname.slice(4));
      }
    }
  });

  it('shows no raw URL to a repository file that does not exist', () => {
    for (const m of prose(readme).matchAll(
      /`((?:evidence|spec|packages|apps|scripts|assets)\/[\w./@-]+\.(?:ts|tsx|json|md|txt|mjs|sha256|jsonl|py|svg|png))`/g,
    ))
      expect(existsSync(join(repo, m[1] ?? '')), m[1]).toBe(true);
  });
});

describe('the claims table', () => {
  const section = (() => {
    const at = readme.indexOf('\n### Claims and where to check them\n');
    const end = readme.indexOf('\n## ', at + 1);
    return readme.slice(at, end);
  })();

  it('names only files and folders that exist, and has the proofs the plan asks for', () => {
    const where = ['', 'evidence/live-run-2026-12-09/', 'evidence/receipt-log-and-bundles/'];
    const tokens = [...section.matchAll(/`([^`\s…<>]+)`/g)].map((m) => m[1] ?? '');
    const paths = tokens.filter(
      (tk) =>
        /^(?:evidence|spec|packages|apps|scripts)\//.test(tk) ||
        /^[\w.-]+\.(?:txt|json|md|mjs)$/.test(tk) ||
        tk === '.env.example',
    );
    expect(paths.length).toBeGreaterThan(20);
    for (const p of paths)
      expect(
        where.some((w) => existsSync(join(repo, w, p))),
        p,
      ).toBe(true);
    expect((section.match(/^\| /gm) ?? []).length).toBeGreaterThanOrEqual(16);
    for (const claim of [
      'refused once its owner revokes',
      'real Base Sepolia transaction',
      'is frozen',
      'No key or secret value is committed',
      'The test counts',
    ])
      expect(section, claim).toContain(claim);
  });

  it('cites invariants that exist', () => {
    const numbers = [...readme.matchAll(/[Ii]nvariants? (\d+)(?: and (\d+))?/g)]
      .flatMap((m) => [m[1], m[2]])
      .filter(Boolean)
      .map(Number);
    expect(numbers.length).toBeGreaterThan(3);
    for (const n of numbers) expect(n).toBeLessThanOrEqual(facts.threatModel.invariants);
  });
});

describe('the excerpts are the recorded outputs', () => {
  const recorded = [
    'evidence/live-run-2026-12-09/live-payment-replay-online.txt',
    'evidence/live-run-2026-12-09/live-refusal-replay-online.txt',
    'evidence/receipt-log-and-bundles/bundle-verify-offline.txt',
    'evidence/receipt-log-and-bundles/bundle-verify-tampered.txt',
    'evidence/receipt-log-and-bundles/log-verify-online.txt',
  ]
    .map(read)
    .join('\n');

  it('has every check line of the code blocks before the reference in a recorded output, whole', () => {
    const lines = fences(front)
      .filter((b) => b.info === '')
      .flatMap((b) => b.lines)
      .filter(
        (l) =>
          /^\s+(?:PASS|FAIL|WARN|SKIP)\s{2}/.test(l) ||
          /^receipt [0-9a-f]{64}$/.test(l) ||
          l === 'result: PASS',
      );
    expect(lines.length).toBeGreaterThan(15);
    for (const line of lines) expect(recorded, line).toContain(line.trimEnd());
  });

  it('says the replay of the live payment is the one the file records', () => {
    expect(read('evidence/live-run-2026-12-09/live-payment-replay-online.txt')).toContain('result: PASS');
    expect(front).toContain('That run is 35 passes and 1 skip');
  });
});

describe('the libraries and their versions', () => {
  const manifests = [
    'package.json',
    ...['packages', 'apps'].flatMap((d) => readdirSync(join(repo, d)).map((n) => `${d}/${n}/package.json`)),
  ].filter((p) => existsSync(join(repo, p)));
  const pinned = new Map<string, Set<string>>();
  for (const m of manifests) {
    const pkg = JSON.parse(read(m)) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      if (!pinned.has(name)) pinned.set(name, new Set());
      pinned.get(name)?.add(version);
    }
  }
  const lock = read('pnpm-lock.yaml');
  const section = readme.slice(
    readme.indexOf('### Libraries behind the claims'),
    readme.indexOf('## Licence'),
  );
  const rows = [...section.matchAll(/^\| `([^`]+)`\s*\| ([\d.]+)\s*\|/gm)].map((m) => [
    m[1] ?? '',
    m[2] ?? '',
  ]);

  it('lists each library with the version a package.json pins, and the lockfile has it', () => {
    expect(rows.length).toBeGreaterThanOrEqual(20);
    for (const [name, version] of rows) {
      expect(pinned.get(name ?? '')?.has(version ?? ''), `${name} ${version}`).toBe(true);
      expect(
        lock.includes(`${name}@${version}`) ||
          lock.includes(`'${name}@${version}`) ||
          lock.includes(`${name}:\n        specifier: ${version}`),
        `lock: ${name}@${version}`,
      ).toBe(true);
    }
  });

  it('names every library the claims rest on: the SDK, the wallet helpers, x402, viem, Next.js and React', () => {
    const names = rows.map((r) => r[0]);
    for (const n of [
      '@concordium/web-sdk',
      '@concordium/browser-wallet-api-helpers',
      '@x402/core',
      '@x402/evm',
      'viem',
      'next',
      'react',
    ])
      expect(names, n).toContain(n);
  });

  it('keeps the two development dependencies of the logo script exact, in the web app only', () => {
    const web = JSON.parse(read('apps/web/package.json')) as { devDependencies: Record<string, string> };
    for (const n of ['fontkit', 'sharp']) {
      expect(web.devDependencies[n], n).toMatch(/^\d+\.\d+\.\d+$/);
      expect(pinned.get(n)?.size, n).toBe(1);
    }
    expect(read('apps/web/scripts/render-brand.mjs')).toContain("from 'fontkit'");
  });
});

describe('the repository layout', () => {
  const section = readme.slice(
    readme.indexOf('\n## Repository layout\n'),
    readme.indexOf('\n## Reference\n'),
  );

  it('names every top-level folder, package and app, each of which exists', () => {
    const paths = [...section.matchAll(/^\| `([^`]+)`/gm)].map((m) => m[1] ?? '');
    for (const p of paths) expect(existsSync(join(repo, p.replace(/\/$/, ''))), p).toBe(true);
    const tops = readdirSync(repo).filter(
      (n) => statSync(join(repo, n)).isDirectory() && !['node_modules', '.git'].includes(n),
    );
    for (const dir of tops) {
      if (dir === 'apps' || dir === 'packages') {
        for (const sub of readdirSync(join(repo, dir)).filter((n) =>
          statSync(join(repo, dir, n)).isDirectory(),
        ))
          expect(paths, `${dir}/${sub}`).toContain(`${dir}/${sub}`);
      } else
        expect(
          paths.some((p) => p === `${dir}/` || p.startsWith(`${dir}/`)),
          dir,
        ).toBe(true);
    }
    expect(paths).toContain('assets/brand/');
  });
});

describe('the logo kit', () => {
  const brand = join(repo, 'assets/brand');
  const svgs = [
    'wordmark-horizontal-light',
    'wordmark-horizontal-dark',
    'mark-seal-light',
    'mark-seal-dark',
    'cover-1920x1080',
  ];
  const pngs: [string, number, number][] = [];
  for (const size of [512, 1024]) {
    for (const base of [
      'wordmark-horizontal-light',
      'wordmark-horizontal-dark',
      'mark-seal-light',
      'mark-seal-dark',
    ])
      pngs.push(
        [`${base}-${size}.png`, size, 0],
        [`${base}-${size}-${base.endsWith('light') ? 'on-ink' : 'on-paper'}.png`, size, 0],
      );
  }
  pngs.push(['cover-1920x1080.png', 1920, 1080]);

  it('has every SVG, with the text outlined and nothing external', () => {
    for (const name of svgs) {
      const svg = readFileSync(join(brand, 'svg', `${name}.svg`), 'utf8');
      expect(svg, name).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      expect(svg, name).not.toMatch(/<text[\s>]|<tspan|<textPath/i);
      expect(svg, name).not.toMatch(/font-family|font-size|@font-face|@import/i);
      expect(svg, name).not.toMatch(/<image|<use|<script|<style|<foreignObject|xlink:href|\shref=|url\(/i);
      const urls = [...svg.matchAll(/https?:\/\/[^"'\s)]+/g)]
        .map((m) => m[0])
        .filter((u) => u !== 'http://www.w3.org/2000/svg');
      expect(urls, name).toEqual([]);
      expect(svg, name).toContain('<path');
      expect(svg.includes(DASH), name).toBe(false);
    }
  });

  it('has every PNG, at the size its name says, under 400 KB, in the identity’s colours', () => {
    for (const [name, width, height] of pngs) {
      const file = join(brand, 'png', name);
      expect(existsSync(file), name).toBe(true);
      const bytes = readFileSync(file);
      expect(bytes.subarray(1, 4).toString(), name).toBe('PNG');
      expect(bytes.readUInt32BE(16), `${name} width`).toBe(width);
      if (height > 0) expect(bytes.readUInt32BE(20), `${name} height`).toBe(height);
      else if (name.startsWith('mark-')) expect(bytes.readUInt32BE(20), `${name} is square`).toBe(width);
      else expect(bytes.readUInt32BE(20) / width, `${name} ratio`).toBeCloseTo(1 / 4.982, 2);
      expect(bytes.length, name).toBeLessThan(400 * 1024);
      // the colour type: transparent files have an alpha channel, the files on a background do not need one
      // (an indexed PNG says it with a tRNS chunk)
      if (!/-on-(ink|paper)\.png$/.test(name) && !name.startsWith('cover'))
        expect([4, 6].includes(bytes[25] ?? 0) || bytes.includes(Buffer.from('tRNS')), `${name} alpha`).toBe(
          true,
        );
    }
  });

  it('is described by its README: every file, the colours, the fonts and their licence, clear space and minimum size', () => {
    const doc = read('assets/brand/README.md');
    expect(doc.includes(DASH)).toBe(false);
    for (const name of svgs) expect(doc, name).toContain(`svg/${name}.svg`);
    for (const [name] of pngs) {
      const short = name.replace(/-(512|1024)(-on-ink|-on-paper)?\.png$/, '');
      expect(doc, name).toContain(short);
    }
    for (const colour of ['#0D0D0B', '#ECE7DC', '#E8B931', '#D0675A', '#8FB98B'])
      expect(doc, colour).toContain(colour);
    for (const word of [
      'SIL Open Font License',
      'Instrument Serif',
      'Schibsted Grotesk',
      'IBM Plex Mono',
      'Clear space',
      'Minimum size',
    ])
      expect(doc, word).toContain(word);
    for (const link of linksOf(doc).filter((l) => !/^(https?:|#)/.test(l)))
      expect(existsSync(join(repo, 'assets/brand', link)), link).toBe(true);
    expect(doc).toContain('node apps/web/scripts/render-brand.mjs');
    expect(dirname(join(brand, 'README.md'))).toBe(brand);
  });

  it('is built from the site’s own identity: its colours are the tokens’', () => {
    const tokens = read('apps/web/src/styles/tokens.css').toLowerCase();
    for (const colour of ['#0d0d0b', '#ece7dc', '#e8b931', '#d0675a', '#8fb98b'])
      expect(tokens, colour).toContain(colour);
    const script = read('apps/web/scripts/render-brand.mjs');
    for (const colour of ['#0D0D0B', '#ECE7DC', '#E8B931']) expect(script, colour).toContain(colour);
    // the wordmark is Wordmark.tsx variant 1 with header.css: the serif at 1.5em, the heavy part at 0.64em and 0.16em of spacing, a 0.28em gap
    for (const piece of ['1.5 * em', '0.64 * em', '0.16 * heavySize', '0.28 * em'])
      expect(script, piece).toContain(piece);
    expect(read('apps/web/src/styles/header.css')).toMatch(/\.wm__serif[^}]*font-size: 1\.5em/);
    expect(read('apps/web/src/styles/header.css')).toMatch(
      /\.wm__heavy[^}]*font-size: 0\.64em[^}]*letter-spacing: 0\.16em/,
    );
  });
});

describe('the formatting check', () => {
  it('ignores the sample receipts, which are byte-for-byte copies of evidence', () => {
    expect(read('.prettierignore').split('\n')).toContain('apps/web/public/samples');
  });
});
