import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KNOWN_REASONS, REFUSAL_GROUPS } from '../src/lib/app/refusals';
import { CHECK_NOTE_LIST } from '../src/lib/app/check-notes';
import generated from '../src/lib/docs/facts.generated.json';
import { allowedNumbers, fmt, getDocsFacts } from '../src/lib/docs/facts';
import {
  GROUP_TITLE,
  blockHeadings,
  blockText,
  headingsOf,
  inlineToText,
  linksOf,
  parseInline,
  sectionsOf,
  toMarkdown,
  type Block,
  type Page,
} from '../src/lib/docs/model';
import { INTRODUCTION, NAV_GROUPS, NAV_ITEMS, hrefOf, neighbours } from '../src/lib/docs/nav';
import { buildPages } from '../src/lib/docs/pages';
import { entriesOf, search } from '../src/lib/docs/search';
import { FOOTER_COLUMNS, GITHUB_URL, REPO_FILE_BASE, REPO_TREE_BASE } from '../src/lib/site';

// The docs: every page of the sidebar renders data with a title and a summary; no link is broken; every number comes from the facts
// module; the page of refusals is the table of refusals.ts; every page has its Markdown and is in the search index.
const web = fileURLToPath(new URL('..', import.meta.url));
const repo = resolve(web, '../..');
const read = (p: string) => readFileSync(join(web, p), 'utf8');
const DASH = String.fromCharCode(0x2014);

const facts = getDocsFacts();
const pages = buildPages(facts);
const bySlug = new Map(pages.map((p) => [p.slug, p]));

/** The text of every string of a page that is prose (a code block, a source list and a code span are not), for the number check. */
function prose(page: Page): string {
  const plain = (s: string): string =>
    parseInline(s)
      .filter((n) => n.k !== 'code')
      .map((n) => (n.k === 'link' ? n.text : n.text))
      .join('');
  const of = (b: Block): string => {
    switch (b.t) {
      case 'code':
      case 'source':
        return '';
      case 'h2':
      case 'h3':
      case 'p':
        return plain(b.text);
      case 'ul':
      case 'ol':
        return b.items.map(plain).join('\n');
      case 'table':
        return [b.caption ?? '', ...b.head, ...b.rows.flat()].map(plain).join('\n');
      case 'callout':
        return `${b.title}. ${plain(b.text)}`;
      case 'cards':
        return b.items.map((c) => `${c.title} ${plain(c.text)}`).join('\n');
      case 'visual':
        return `${b.label}. ${plain(b.md)}`;
    }
  };
  return [page.title, plain(page.summary), ...page.blocks.map(of)].join('\n');
}

describe('the sidebar and the pages', () => {
  it('has two groups with their headings, and every item is its own page with a title and a summary', () => {
    expect(NAV_GROUPS.map((g) => g.title)).toEqual(['User docs', 'Developer docs']);
    expect(GROUP_TITLE).toEqual({ user: 'User docs', dev: 'Developer docs' });
    expect(pages.map((p) => p.slug)).toEqual(NAV_ITEMS.map((n) => n.slug));
    expect(new Set(pages.map((p) => p.slug)).size).toBe(pages.length);
    for (const item of NAV_ITEMS) {
      const page = bySlug.get(item.slug)!;
      expect(page, item.slug).toBeDefined();
      expect(page.title, item.slug).toBe(item.title);
      expect(page.group, item.slug).toBe(item.group);
      expect(page.summary.length, item.slug).toBeGreaterThan(40);
      expect(page.blocks.length, item.slug).toBeGreaterThan(3);
      expect(item.slug, item.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it('opens the introduction at /docs and every other page at /docs/<slug>', () => {
    expect(hrefOf(INTRODUCTION)).toBe('/docs');
    expect(hrefOf('how-it-works')).toBe('/docs/how-it-works');
    expect(NAV_ITEMS[0]!.slug).toBe(INTRODUCTION);
    const route = read('src/app/docs/[slug]/page.tsx');
    expect(route).toContain('generateStaticParams');
    expect(route).toContain('dynamicParams = false');
    expect(existsSync(join(web, 'src/app/docs/page.tsx'))).toBe(true);
    expect(read('src/app/docs/page.tsx')).toContain('INTRODUCTION');
  });

  it('keeps the user pages before the developer pages, with the introduction first and the glossary last of the user pages', () => {
    const groups = NAV_ITEMS.map((n) => n.group);
    expect(groups.indexOf('dev')).toBe(groups.lastIndexOf('user') + 1);
    expect(NAV_ITEMS.filter((n) => n.group === 'user').at(-1)!.slug).toBe('glossary');
  });

  it('gives each page a previous and a next card, except the first and the last', () => {
    expect(neighbours(NAV_ITEMS[0]!.slug).prev).toBeNull();
    expect(neighbours(NAV_ITEMS.at(-1)!.slug).next).toBeNull();
    expect(neighbours('how-it-works')).toEqual({ prev: NAV_ITEMS[0], next: NAV_ITEMS[2] });
  });

  it('has ordered headings, unique anchors, and no h1 in the content (the page’s title is its one h1)', () => {
    for (const page of pages) {
      const heads = headingsOf(page);
      expect(heads.length, page.slug).toBeGreaterThanOrEqual(1);
      expect(new Set(heads.map((h) => h.id)).size, page.slug).toBe(heads.length);
      for (const h of heads) expect(h.id, `${page.slug}: ${h.text}`).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      // an h3 never comes before the first h2 of the page
      const firstH2 = page.blocks.findIndex((b) => b.t === 'h2');
      const firstH3 = page.blocks.findIndex((b) => b.t === 'h3');
      if (firstH3 !== -1 && firstH2 !== -1) expect(firstH3 > firstH2, page.slug).toBe(true);
      expect(blockHeadings(page).filter(Boolean).length, page.slug).toBe(heads.length);
    }
    const view = read('src/components/docs/PageView.tsx');
    expect(view.match(/<MaskHeading as="h1"/g)).toHaveLength(1);
    expect(view).not.toContain('<h1');
  });

  it('is in the site’s own frame: the footer’s Docs link leads here, and the placeholder and its rules are gone', () => {
    const learn = FOOTER_COLUMNS.find((c) => c.title === 'LEARN')!;
    expect(learn.links.find((l) => l.label === 'Docs')?.href).toBe('/docs');
    expect(existsSync(join(web, 'src/components/Placeholder.tsx'))).toBe(false);
    expect(existsSync(join(web, 'src/styles/brand.css'))).toBe(false);
    expect(read('src/app/layout.tsx')).not.toContain('brand.css');
    expect(read('src/app/layout.tsx')).toContain('<Header />');
    expect(read('src/app/layout.tsx')).toContain('<Footer />');
  });
});

describe('links', () => {
  const allLinks = (page: Page): string[] => {
    const out: string[] = [...linksOf(page.summary)];
    for (const b of page.blocks) {
      switch (b.t) {
        case 'h2':
        case 'h3':
        case 'p':
          out.push(...linksOf(b.text));
          break;
        case 'ul':
        case 'ol':
          for (const i of b.items) out.push(...linksOf(i));
          break;
        case 'table':
          for (const c of b.rows.flat()) out.push(...linksOf(c));
          break;
        case 'callout':
          out.push(...linksOf(b.text));
          break;
        case 'cards':
          for (const c of b.items) out.push(c.href, ...linksOf(c.text));
          break;
        case 'visual':
          out.push(...linksOf(b.md));
          break;
        default:
          break;
      }
    }
    return out;
  };

  it('has no broken internal link or anchor, and every link to the repository points at a file or a folder that exists', () => {
    const broken: string[] = [];
    let internal = 0;
    let repoLinks = 0;
    for (const page of pages) {
      for (const href of allLinks(page)) {
        if (href.startsWith('/docs')) {
          internal += 1;
          const [path, anchor] = href.split('#') as [string, string | undefined];
          const slug = path === '/docs' ? INTRODUCTION : path.replace(/^\/docs\//, '');
          const target = bySlug.get(slug);
          if (target === undefined) broken.push(`${page.slug}: ${href} (no such page)`);
          else if (anchor !== undefined && !headingsOf(target).some((h) => h.id === anchor))
            broken.push(`${page.slug}: ${href} (no such section)`);
        } else if (href === '/app' || href === '/app/verify' || href === '/') {
          // the site's own routes
        } else if (href.startsWith(`${REPO_FILE_BASE}/`) || href.startsWith(`${REPO_TREE_BASE}/`)) {
          repoLinks += 1;
          const path = href
            .replace(`${REPO_FILE_BASE}/`, '')
            .replace(`${REPO_TREE_BASE}/`, '')
            .split('#')[0]!;
          if (!existsSync(join(repo, path))) broken.push(`${page.slug}: ${href} (no such file)`);
        } else if (!/^https:\/\//.test(href)) {
          broken.push(`${page.slug}: ${href} (not a link this page may hold)`);
        }
      }
    }
    expect(broken).toEqual([]);
    expect(internal).toBeGreaterThan(10);
    expect(repoLinks).toBeGreaterThanOrEqual(1);
  });

  it('names, in each page’s Source list, only files and folders that exist in the repository', () => {
    const missing: string[] = [];
    let listed = 0;
    for (const page of pages)
      for (const b of page.blocks)
        if (b.t === 'source')
          for (const f of b.files) {
            listed += 1;
            if (!existsSync(join(repo, f))) missing.push(`${page.slug}: ${f}`);
          }
    expect(missing).toEqual([]);
    expect(listed).toBeGreaterThan(40);
  });

  it('gives every card an address that is a page of the docs', () => {
    for (const page of pages)
      for (const b of page.blocks)
        if (b.t === 'cards')
          for (const c of b.items)
            expect(bySlug.has(c.href.replace(/^\/docs\/?/, '') || INTRODUCTION), c.href).toBe(true);
  });
});

describe('numbers', () => {
  const allowed = allowedNumbers(facts);
  // what a prose string may hold that is not a count of this project: a date, a version, an RFC, a length of a hex or base58 string
  const strip = (s: string): string =>
    s
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
      .replace(
        /\b\d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December)( \d{4})?/g,
        ' ',
      )
      .replace(/\b\d+\.\d+\.\d+\b/g, ' ')
      .replace(/\b[Vv]ersion \d\b/g, ' ')
      .replace(/\bRFC \d+/g, ' ')
      .replace(/\b\d+ (lowercase )?(hex|base58)\b/g, ' ')
      // an HTTP status code is the protocol's, and the number of a numbered line of a diagram is a label
      .replace(/\b(?:200|202|400|401|402|403|404|405|409|410|413|415|429|431|500|502|503|504)\b/g, ' ')
      .replace(/(?<=\. )\d+\. (?=[A-Z])/g, ' ');

  it('comes, every number of a page’s prose, from the facts module (a bare number typed by hand fails)', () => {
    const stray: string[] = [];
    for (const page of pages) {
      const text = strip(prose(page));
      for (const m of text.matchAll(/(?<![\w.:/#-])\d[\d,]*(?:\.\d+)?(?![\w:/-])/g)) {
        const token = m[0].replace(/,$/, '');
        if (!allowed.has(token))
          stray.push(
            `${page.slug}: "${token}" near "${text.slice(Math.max(0, m.index - 25), m.index + 25).replace(/\s+/g, ' ')}"`,
          );
      }
    }
    expect(stray).toEqual([]);
  });

  it('reads its numbers from a snapshot of the repository that is current (a stale snapshot fails)', async () => {
    const { computeFacts } = (await import('../scripts/docs-facts.mjs')) as {
      computeFacts: () => Promise<unknown>;
    };
    const fresh = JSON.parse(JSON.stringify(await computeFacts())) as unknown;
    expect(generated).toEqual(fresh);
  }, 60_000);

  it('has the facts the docs state: the receipts and their split, the transactions, the tests, the relay’s limits', () => {
    expect(facts.n.receipts).toBe(facts.n.receiptsFrozen + facts.n.receiptsOlder);
    expect(facts.n.receiptsOlder).toBe(facts.olderFormat.length);
    expect(facts.n.txTotal).toBe(facts.n.txBase + facts.n.txCcd);
    expect(facts.n.tests).toBeGreaterThan(2000);
    expect(facts.n.relayMethods).toBe(11);
    expect(facts.n.liveChecks).toBe(facts.n.liveChecksPass + facts.n.liveChecksSkip);
    expect(fmt(facts.n.tests)).toMatch(/^\d,\d{3}$/);
    expect(facts.priceUsdc).toBe('0.001');
  });
});

describe('the page of refusals', () => {
  it('lists exactly the codes of refusals.ts, each once, with the app’s own messages', () => {
    const listed = REFUSAL_GROUPS.flatMap((g) => g.codes);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...KNOWN_REASONS].sort());
    const page = bySlug.get('refusals-explained')!;
    const visual = page.blocks.find((b) => b.t === 'visual' && b.name === 'refusal-table');
    expect(visual).toBeDefined();
    const md = visual && visual.t === 'visual' ? visual.md : '';
    for (const code of KNOWN_REASONS) expect(md, code).toContain(code);
    // the table is made from the app's table, by the component, not written again
    const slot = read('src/components/docs/VisualSlot.tsx');
    expect(slot).toContain('REFUSAL_GROUPS');
    expect(slot).toContain('messageFor(code)');
  });
});

describe('the explanations of warnings and skips', () => {
  it('shows the verifier’s own table, so the docs and the verifier say the same', () => {
    const page = bySlug.get('verifying-a-receipt')!;
    const visual = page.blocks.find((b) => b.t === 'visual' && b.name === 'check-table');
    const md = visual && visual.t === 'visual' ? visual.md : '';
    for (const c of CHECK_NOTE_LIST) expect(md, c.check).toContain(c.note);
    expect(read('src/components/docs/VisualSlot.tsx')).toContain('CHECK_NOTE_LIST');
  });
});

describe('Copy as Markdown', () => {
  it('exists on every page and contains its title, its summary and every heading', () => {
    expect(read('src/components/docs/PageView.tsx')).toContain(
      '<CopyMarkdown markdown={toMarkdown(page, origin)} />',
    );
    for (const page of pages) {
      const md = toMarkdown(page);
      expect(md.startsWith(`# ${page.title}\n`), page.slug).toBe(true);
      expect(md, page.slug).toContain(page.summary.slice(0, 30));
      expect(inlineToText(page.summary).length, page.slug).toBeGreaterThan(30);
      for (const h of headingsOf(page))
        expect(md, `${page.slug}: ${h.text}`).toContain(`${h.level === 2 ? '##' : '###'} ${h.text}`);
      expect(md.includes(DASH), page.slug).toBe(false);
      // no HTML tag in the Markdown (a placeholder such as <id> is inside a code span)
      expect(md.replace(/`[^`]*`/g, '').replace(/```[\s\S]*?```/g, ''), page.slug).not.toMatch(
        /<\/?[a-z][^>]*>/i,
      );
    }
  });

  it('turns a diagram into a short text description, and a table into a Markdown table', () => {
    const how = toMarkdown(bySlug.get('how-it-works')!);
    expect(how).toMatch(/\(a diagram on the page\)/);
    expect(how).toContain('Bind (');
    const arch = toMarkdown(bySlug.get('architecture')!);
    expect(arch).toContain('Five regions.');
    expect(arch).toMatch(/\| --- \| --- \| --- \|/);
    const refusals = toMarkdown(bySlug.get('refusals-explained')!);
    expect(refusals).toContain('key_bound_no_active_agent');
  });
});

describe('search', () => {
  const entries = pages.flatMap(entriesOf);

  it('indexes every page by its title, every h2 section by its heading, and the text of all of it', () => {
    for (const page of pages) {
      const own = entries.filter((e) => e.slug === page.slug);
      expect(own.length, page.slug).toBeGreaterThan(1);
      expect(own[0]!.heading, page.slug).toBeNull();
      expect(own[0]!.href, page.slug).toBe(hrefOf(page.slug));
      for (const s of sectionsOf(page).filter((x) => x.heading !== null))
        expect(
          own.some((e) => e.heading === s.heading && e.href.endsWith(`#${s.id}`)),
          `${page.slug}: ${s.heading}`,
        ).toBe(true);
    }
    expect(new Set(entries.map((e) => e.slug))).toEqual(new Set(NAV_ITEMS.map((n) => n.slug)));
  });

  it('finds a page by a word of its title or a code or a command, ranks the heading above the text, and groups by User and Developer docs', () => {
    const top = (q: string) => search(entries, q, 5)[0]?.entry;
    expect(top('glossary')?.slug).toBe('glossary');
    expect(
      search(entries, 'key_bound_no_active_agent', 8).some((h) => h.entry.slug === 'refusals-explained'),
    ).toBe(true);
    expect(search(entries, 'allegedly replay', 8).some((h) => h.entry.slug === 'command-line-verifier')).toBe(
      true,
    );
    expect(search(entries, 'rate limit', 8).some((h) => h.entry.slug === 'public-service-api')).toBe(true);
    expect(search(entries, 'nothing that matches this xyzzy', 8)).toEqual([]);
    const groups = new Set(search(entries, 'receipt', 14).map((h) => h.entry.group));
    expect(groups.has('user') && groups.has('dev')).toBe(true);
    // every word must be there
    expect(search(entries, 'glossary xyzzy', 8)).toEqual([]);
  });

  it('is one static file made at build time, fetched when the dialog first opens, with the shortcut and the keys', async () => {
    const route = read('src/app/docs/search-index.json/route.ts');
    expect(route).toContain("dynamic = 'force-static'");
    const { GET } = (await import('../src/app/docs/search-index.json/route')) as { GET: () => Response };
    const served = (await GET().json()) as { slug: string }[];
    expect(new Set(served.map((e) => e.slug))).toEqual(new Set(NAV_ITEMS.map((n) => n.slug)));
    const dialog = read('src/components/docs/SearchDialog.tsx');
    for (const needle of [
      "'ArrowDown'",
      "'ArrowUp'",
      "'Enter'",
      "'Escape'",
      '/docs/search-index.json',
      'role="combobox"',
      'aria-modal="true"',
    ])
      expect(dialog, needle).toContain(needle);
    const shell = read('src/components/docs/DocsShell.tsx');
    expect(shell).toContain("event.key.toLowerCase() === 'k'");
    expect(shell).toContain('event.ctrlKey || event.metaKey');
    expect(dialog + shell).not.toMatch(/https?:\/\/(?!github)/);
  });
});

describe('the frame: sidebar, drawer, contents', () => {
  const shell = read('src/components/docs/DocsShell.tsx');

  it('has the search and "Open app" at the top of the sidebar, the two groups, and GitHub at the bottom', () => {
    expect(shell).toContain('the docs</span>');
    expect(shell).toContain('Open app');
    expect(shell.indexOf('className="dx-search-trigger"')).toBeLessThan(shell.indexOf('dx-side__app'));
    expect(shell.indexOf('dx-side__app')).toBeLessThan(shell.indexOf('NAV_GROUPS.map'));
    expect(shell.indexOf('NAV_GROUPS.map')).toBeLessThan(shell.indexOf('href={GITHUB_URL}'));
    expect(shell).toContain("aria-current={current === item.slug ? 'page' : undefined}");
    expect(GITHUB_URL).toMatch(/^https:\/\/github\.com\//);
  });

  it('becomes a drawer on a phone: a dialog that closes on Escape and keeps Tab inside', () => {
    expect(shell).toContain('role="dialog"');
    expect(shell).toContain("event.key === 'Escape'");
    expect(shell).toContain("event.key === 'Tab'");
    const css = read('src/styles/docs.css');
    expect(css).toMatch(/\.dx-side \{\s*display: none;/);
    expect(css).toMatch(/@media \(min-width: 1024px\) \{\s*\.dx-side \{\s*display: block;/);
  });

  it('folds "On this page" into a collapsible list on a phone and highlights the section in view', () => {
    const toc = read('src/components/docs/Toc.tsx');
    expect(toc).toContain('aria-label="On this page"');
    expect(toc).toContain('aria-expanded={open}');
    expect(toc).toContain("aria-current={active === h.id ? 'location' : undefined}");
    const css = read('src/styles/docs.css');
    expect(css).toMatch(/\.dx-toc__toggle \{[^}]*display: flex/);
    expect(css).toMatch(/@media \(min-width: 1360px\) \{[^}]*\.dx-toc/s);
  });

  it('scrolls tables and code sideways inside their own frame, never the page', () => {
    const css = read('src/styles/docs.css');
    expect(css).toMatch(/\.dx-table \{[^}]*overflow-x: auto/);
    expect(css).toMatch(/\.dx-codeblock__pre \{[^}]*overflow-x: auto/);
    expect(css).toMatch(/\.dx-arch__scroll \{[^}]*overflow-x: auto/);
  });
});

describe('the look', () => {
  it('uses no gradient and no em dash in the docs’ styles, components and pages', () => {
    const files = [
      'src/styles/docs.css',
      ...[
        'DocsShell',
        'SearchDialog',
        'PageView',
        'VisualSlot',
        'LifecycleDiagram',
        'ArchitectureDiagram',
        'LabelledReceipt',
        'LiveReplay',
        'LiveBudget',
        'Toc',
        'CodeBlock',
        'CopyMarkdown',
        'Inline',
      ].map((c) => `src/components/docs/${c}.tsx`),
      ...['model', 'nav', 'search', 'diagrams', 'receipt-parts', 'facts'].map((l) => `src/lib/docs/${l}.ts`),
      ...['user', 'dev-a', 'dev-b', 'developer', 'build', 'index'].map((l) => `src/lib/docs/pages/${l}.ts`),
    ];
    for (const f of files) {
      const text = read(f);
      expect(/gradient\(/i.test(text), f).toBe(false);
      expect(text.includes(DASH), f).toBe(false);
    }
    for (const page of pages) {
      expect(prose(page).includes(DASH), page.slug).toBe(false);
      expect(page.blocks.map(blockText).join(' ').includes(DASH), page.slug).toBe(false);
    }
  });

  it('respects reduced motion: the lifecycle is armed only when motion is welcome, and the css lets everything show without it', () => {
    const life = read('src/components/docs/LifecycleDiagram.tsx');
    expect(life).toContain('prefers-reduced-motion: reduce');
    expect(life).toContain('() => false'); // the server's answer is "not armed": without script every stage is there
    expect(read('src/styles/docs.css')).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });

  it('labels its diagrams, keeps focus visible and reaches the sidebar, drawer, search and parts by keyboard', () => {
    const arch = read('src/components/docs/ArchitectureDiagram.tsx');
    expect(arch).toContain('role="group"');
    expect(arch).toContain('aria-label="Architecture:');
    expect(arch).toContain('tabIndex={0}');
    expect(arch).toContain('onFocus');
    const rc = read('src/components/docs/LabelledReceipt.tsx');
    expect(rc).toContain('aria-pressed');
    expect(rc).toContain('onFocus');
    expect(read('src/styles/docs.css')).toContain('.dx-arch__node:focus-visible rect');
  });

  it('shows the lifecycle in the five stages of the brief, each with what it proves and what it does not', () => {
    const how = bySlug.get('how-it-works')!;
    const md = how.blocks
      .filter((b) => b.t === 'visual')
      .map((b) => (b.t === 'visual' ? b.md : ''))
      .join(' ');
    for (const stage of ['Bind', 'Pay', 'Replay', 'Revoke', 'Refuse']) expect(md).toContain(`${stage} (`);
    expect(md).toContain('It proves:');
    expect(md).toContain('It does not prove:');
  });

  it('embeds the verifier’s own pieces in the live replay, and does not start a replay by itself', () => {
    const live = read('src/components/docs/LiveReplay.tsx');
    expect(live).toContain("import('@/lib/app/replay')");
    expect(live).toContain("from '../app/checks'");
    expect(live).toContain('/samples/live-run-payment.json');
    expect(live).toContain('onClick={() => void run()}');
    expect(live).not.toMatch(/useEffect\(\(\) => \{[^}]*run\(\)/);
    // a clear fallback if the node does not answer
    expect(live).toContain('dx-live__fallback');
  });

  it('asks the service for one live number through the forwarder, and falls back quietly', () => {
    const budget = read('src/components/docs/LiveBudget.tsx');
    expect(budget).toContain("callApi<SponsorInfo>('GET', 'sponsor/info')");
    expect(budget).toContain("'not reachable'");
  });
});
