import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { sponsorDailyLimits } from '../src/lib/app/api';
import { isExpectedRefusal, refusalNote } from '../src/lib/app/case-model';
import { KNOWN_REASONS, liveLimitNote, messageFor } from '../src/lib/app/refusals';
import { SealMark } from '../src/components/SealMark';
import { getDocsFacts } from '../src/lib/docs/facts';
import { inlineToText, toMarkdown } from '../src/lib/docs/model';
import { buildPages } from '../src/lib/docs/pages';
import { FAQ, MAINNET_SENTENCE, SITE_URL } from '../src/lib/site';

// Round 8: the step H dossier wording, the seal's ring text, the sponsor's limits as the service reports them, absolute links in
// the Markdown, the mainnet sentence, the exit codes, the threat model's revision and the environment file's names.
const web = fileURLToPath(new URL('..', import.meta.url));
const repo = resolve(web, '../..');
const read = (p: string) => readFileSync(join(web, p), 'utf8');
const readRepo = (p: string) => readFileSync(join(repo, p), 'utf8');
const facts = getDocsFacts();
const pages = buildPages(facts);
const bySlug = new Map(pages.map((p) => [p.slug, p]));
const textOf = (slug: string): string => JSON.stringify(bySlug.get(slug)!.blocks);

describe('the dossier card of the expected refusal (step H)', () => {
  const live = 'aa_not_accountable:key_bound_no_active_agent';

  it('says what happened, for this refusal, in the dossier', () => {
    for (const reason of ['key_bound_no_active_agent', live, `${live}:detail`]) {
      expect(isExpectedRefusal(reason), reason).toBe(true);
      expect(refusalNote(reason), reason).toEqual({
        title: 'The owner revoked the agent, so no active agent stands behind the key.',
        next: 'That is the refusal you came to see.',
      });
    }
  });

  it('keeps the general message of the code everywhere else, and gives any other refusal its own message', () => {
    expect(messageFor('key_bound_no_active_agent').next).toBe(
      'Register an agent for the key, or the agent was revoked: that is the refusal you came to see.',
    );
    expect(messageFor(live)).toEqual(messageFor('key_bound_no_active_agent'));
    for (const other of ['key_revoked', 'key_not_bound', 'owner_mismatch', undefined, null])
      expect(refusalNote(other as string | undefined), String(other)).toEqual(
        messageFor((other ?? undefined) as string | undefined),
      );
    // the card is the one place that reads the note; the rest of the app reads the general message
    expect(read('src/components/app/EvidenceColumn.tsx')).toContain('refusalNote(r.reason)');
  });
});

describe('the seal’s ring text', () => {
  const html = (text?: string) =>
    renderToStaticMarkup(
      createElement(SealMark, text === undefined ? { className: 'x' } : { className: 'x', text }),
    );

  it('is drawn when there is a text, and not at all when the seal is a decoration', () => {
    expect(html()).toContain('ALLEGEDLY');
    expect(html()).toContain('<textPath');
    expect(html('')).not.toContain('<text');
    expect(html('')).not.toContain('ALLEGEDLY');
    expect(html('')).toContain('<circle');
  });

  it('is left out of every seal that is not part of a receipt card: the stage’s watermark, the notice’s impression and the empty dossiers', () => {
    const all = ['Stage.tsx', 'EvidenceColumn.tsx', 'VerifierApp.tsx'].flatMap((f) =>
      [...read(`src/components/app/${f}`).matchAll(/<SealMark[^>]*\/>/g)].map((m) => m[0]),
    );
    const decorative = all.filter((s) => /className="(stage__watermark|closed__seal|ev__seal)"/.test(s));
    expect(decorative.length).toBe(4);
    for (const s of decorative) expect(s, s).toContain('text=""');
    // the receipt card's own seal (clipped by the card, with the verdict's own ring text) is the one that keeps its words
    expect(read('src/components/app/ReceiptView.tsx')).toContain('text={ringTextOf(f)}');
    expect(read('src/styles/sections.css')).toMatch(/\.receipt\s*\{[^}]*overflow:\s*hidden/);
  });
});

describe('the sponsor’s limits, as the service reports them', () => {
  const info = (day: unknown) => ({ limits: { sponsoredPerDay: day }, budget: {} });

  it('reads the three daily limits from GET /sponsor/info, and nothing else counts', () => {
    expect(sponsorDailyLimits(info({ account: 12, client: 24, global: 90 }))).toEqual({
      account: 12,
      client: 24,
      global: 90,
    });
    for (const bad of [
      null,
      {},
      { limits: {} },
      info(null),
      info({ account: 12, client: 24 }),
      info({ account: 0, client: 24, global: 90 }),
      info({ account: 1.5, client: 24, global: 90 }),
      info({ account: '12', client: 24, global: 90 }),
      info({ account: -1, client: 24, global: 90 }),
    ])
      expect(sponsorDailyLimits(bad), JSON.stringify(bad)).toBeNull();
  });

  it('puts no number and no CLI claim in the messages of the daily limits', () => {
    for (const code of ['rate_limited_account', 'rate_limited_client_daily', 'rate_limited_global']) {
      const m = messageFor(code);
      expect(`${m.title} ${m.next}`, code).not.toMatch(/\d|\bsix\b|\bCLI\b|yourself/i);
    }
    expect(messageFor('rate_limited_account').title).toBe(
      'This account has used its daily allowance of sponsored transactions.',
    );
  });

  it('adds the live number only when the service has reported it', () => {
    const limits = { account: 12, client: 24, global: 90 };
    expect(liveLimitNote('rate_limited_account', limits)).toBe(
      'The sponsor allows 12 a day for each account.',
    );
    expect(liveLimitNote('rate_limited_client_daily', limits)).toBe(
      'The sponsor allows 24 a day for each connection.',
    );
    expect(liveLimitNote('rate_limited_global', limits)).toBe('The sponsor allows 90 a day in all.');
    expect(liveLimitNote('rate_limited_account', null)).toBeNull();
    expect(liveLimitNote('rate_limited_account', undefined)).toBeNull();
    expect(liveLimitNote('would_fail', limits)).toBeNull();
    expect(liveLimitNote(undefined, limits)).toBeNull();
    // the app asks the service once and keeps what it says; the notice reads it from there
    expect(read('src/components/app/case-context.tsx')).toContain('sponsorDailyLimits(info)');
    expect(read('src/components/app/Stage.tsx')).toContain('liveLimitNote(error.reason, c.service?.limits)');
  });

  it('is what the docs show too: defaults from the code in the text, the running service’s values read live', () => {
    for (const slug of ['safety-and-limits', 'public-service-api']) {
      const blocks = bySlug.get(slug)!.blocks;
      expect(
        blocks.some((b) => b.t === 'visual' && b.name === 'live-limits'),
        slug,
      ).toBe(true);
    }
    const widget = read('src/components/docs/LiveLimits.tsx');
    expect(widget).toContain("callApi<SponsorInfo>('GET', 'sponsor/info')");
    expect(widget).toContain('sponsorDailyLimits');
    expect(widget).toContain('did not report its limits');
    expect(read('src/components/docs/VisualSlot.tsx')).toContain("case 'live-limits'");
    // the deployment's values are not written into any page: only the code's defaults, through the facts
    expect(textOf('safety-and-limits')).toContain('default in the code');
    expect(textOf('try-it')).toContain('the running service sets its own and reports them');
    expect(facts.n.sponsoredAccountPerDay).toBe(6);
    expect(facts.n.sponsoredClientPerDay).toBe(12);
    expect(facts.n.sponsoredGlobalPerDay).toBe(90);
  });

  it('has the codes the messages explain', () => {
    for (const code of ['rate_limited_account', 'rate_limited_client_daily', 'rate_limited_global'])
      expect(KNOWN_REASONS).toContain(code);
  });
});

describe('Copy as Markdown has absolute links', () => {
  it('names the site once, in lib/site.ts, and uses it for the Markdown and the metadata', () => {
    expect(SITE_URL).toBe('https://allegedly-autonomous.vercel.app');
    expect(read('src/app/layout.tsx')).toContain('metadataBase: new URL(SITE_URL)');
    // the canonical address of a docs page is its own: pageMetadata puts `path` into `alternates.canonical` (round9.test.ts)
    expect(read('src/app/docs/[slug]/page.tsx')).toContain('path: hrefOf(slug)');
    expect(read('src/app/docs/page.tsx')).toContain('path: hrefOf(INTRODUCTION)');
    expect(read('src/lib/seo.ts')).toContain('alternates: { canonical: page.path }');
    // no other file writes the address
    for (const f of [
      'src/lib/docs/model.ts',
      'src/components/docs/PageView.tsx',
      'src/components/docs/CopyMarkdown.tsx',
    ])
      expect(read(f), f).not.toContain('vercel.app');
  });

  it('makes every link to a page of the site absolute, in every page’s Markdown, and leaves the other links alone', () => {
    for (const page of pages) {
      const md = toMarkdown(page);
      expect(md.match(/\]\(\/[^)]*\)/g) ?? [], page.slug).toEqual([]);
    }
    const how = toMarkdown(bySlug.get('how-it-works')!);
    expect(how).toContain(`](${SITE_URL}/docs/`);
    // the cards of the previous and next pages and the links in tables are made absolute too
    expect(toMarkdown(bySlug.get('introduction')!)).toContain(`](${SITE_URL}/docs/`);
    // an origin can still be given (the old behaviour is the empty one)
    expect(toMarkdown(bySlug.get('how-it-works')!, '')).toMatch(/\]\(\/docs\//);
    expect(toMarkdown(bySlug.get('how-it-works')!, 'https://example.org')).toContain(
      '](https://example.org/docs/',
    );
  });
});

describe('the sentence about mainnet', () => {
  const SENTENCE =
    'The app and demo run on Concordium testnet. The verifier can read the registries on mainnet, but this project sends no mainnet transactions, and binding on mainnet is refused.';

  it('is one constant, and it is the sentence', () => {
    expect(MAINNET_SENTENCE).toBe(SENTENCE);
  });

  it('is true of the code it describes', () => {
    // the verifier reads the mainnet registries; the command line refuses to bind there
    expect(readRepo('packages/core/src/networks.ts')).toContain('MAINNET_REGISTRY');
    expect(readRepo('packages/cli/src/commands/bind.ts')).toMatch(
      /wanted === 'mainnet'\)\s*throw new UsageError\('binding on mainnet is refused/,
    );
  });

  it('is used wherever the docs and the FAQ say what runs on mainnet', () => {
    for (const slug of ['introduction', 'try-it', 'safety-and-limits', 'registries-and-addresses'])
      expect(
        JSON.stringify(bySlug.get(slug)!.blocks).includes(JSON.stringify(SENTENCE).slice(1, -1)),
        slug,
      ).toBe(true);
    expect(FAQ.find((f) => f.q === 'Does it run on mainnet?')!.a).toContain(SENTENCE);
    // no page says a different thing of mainnet in the old words
    for (const page of pages) expect(textOf(page.slug), page.slug).not.toContain('Mainnet is read only');
  });
});

describe('the exit codes of the command line, as the code has them', () => {
  const page = bySlug.get('command-line-verifier')!;
  const table = page.blocks.find((b) => b.t === 'table' && b.caption === 'Exit codes of each command');

  it('has a row for every command', () => {
    expect(table).toBeDefined();
    const rows = table && table.t === 'table' ? table.rows.map((r) => r[0] ?? '') : [];
    for (const c of facts.commands) expect(rows.join(' '), c.name).toContain(`\`${c.name}`);
  });

  it('says that bind status exits 0 after a read whatever the verdict, and key status exits 1 for a refusal', () => {
    const rows = table && table.t === 'table' ? table.rows : [];
    const bind = rows.find((r) => r[0] === '`bind status`')!;
    expect(bind[1]).toContain('whatever the verdict');
    expect(bind[2]).toBe('The registry could not be read.');
    expect(rows.find((r) => r[0] === '`key status`')![2]).toContain('refusal');
    // and that is what the code does
    const bindCode = readRepo('packages/cli/src/commands/bind.ts');
    expect(bindCode).toMatch(/ctx\.stdout\(`\$\{lines\.join\('\\n'\)\}\\n`\);\s*return EXIT\.ok;/);
    expect(readRepo('packages/cli/src/commands/key.ts')).toContain(
      'return accepted ? EXIT.ok : EXIT.refused;',
    );
  });

  it('is told once, in a callout, and the old claim that every command is the same is gone', () => {
    expect(
      page.blocks.some((b) => b.t === 'callout' && b.title === 'bind status and key status differ'),
    ).toBe(true);
    expect(textOf('command-line-verifier')).not.toContain('Exit codes are the same across commands');
  });
});

describe('what the MCP server does not do', () => {
  it('says that its online bundle verification checks no settlement, and that the command line does', () => {
    const callout = bySlug
      .get('mcp-server')!
      .blocks.find(
        (b) => b.t === 'callout' && b.title === 'Online bundle verification does not check settlements',
      );
    expect(callout).toBeDefined();
    expect(callout && callout.t === 'callout' ? inlineToText(callout.text) : '').toContain(
      'The command line does',
    );
    // as the code has it: no settlement checker is given to the online replay
    const tools = readRepo('packages/mcp/src/tools.ts');
    const online = tools.slice(
      tools.indexOf('verifyBundleOnline(input.bundle'),
      tools.indexOf('verifyBundleOffline(input.bundle)'),
    );
    expect(online).not.toContain('settlementChecker');
    expect(readRepo('packages/cli/src/commands/bundle.ts')).toContain(
      'settlementChecker: createSettlementChecker(rpc)',
    );
  });
});

describe('the environment file', () => {
  const env = readRepo('.env.example');
  const names = (text: string) => new Set([...text.matchAll(/\bAA_[A-Z0-9_]+\b/g)].map((m) => m[0]));

  it('holds no value, only names', () => {
    for (const line of env.split('\n')) {
      if (line.startsWith('#') || line.trim() === '') continue;
      expect(line, line).toMatch(/^[A-Z][A-Z0-9_]*=$/);
    }
  });

  it('names every variable the public service reads and the web app reads on its server', () => {
    const service = names(readRepo('apps/demo/src/public/config.ts'));
    const web = names(readRepo('apps/web/src/lib/forward.ts') + readRepo('apps/web/src/lib/node-relay.ts'));
    const listed = names(env);
    // the secrets' file forms are named once, in the comment that explains them
    for (const n of [...service, ...web]) expect(listed.has(n), n).toBe(true);
    for (const n of [
      'AA_PROXY_SECRET_FILE',
      'AA_FACILITATOR_KEY_FILE',
      'AA_RECORDER_KEY_FILE',
      'AA_CCD_SPONSOR_KEY_FILE',
      'AA_SPONSOR_PER_ACCOUNT_PER_DAY',
      'AA_SPONSOR_PER_CLIENT_PER_DAY',
      'AA_SPONSOR_GLOBAL_PER_DAY',
      'AA_API_URL',
      'AA_CCD_NODE_URL',
    ])
      expect(listed.has(n), n).toBe(true);
    // the defaults it writes are the code's
    const config = readRepo('apps/demo/src/public/config.ts');
    expect(config).toContain("'AA_SPONSOR_PER_ACCOUNT_PER_DAY'");
    expect(env).toContain('per account (default 6), per client address (default 12) and in all (default 90)');
  });
});

describe('the threat model after its revision', () => {
  const threat = readRepo('spec/threat-model.md');

  it('has a dated revision note first, and says what changed', () => {
    expect(threat.startsWith('# Threat model\n\n**Revision note, 2026-12-09.**')).toBe(true);
    for (const part of ['section 5', 'section 2.15', 'section 7', 'section 8'])
      expect(threat, part).toContain(part);
  });

  it('describes the code’s order of the sponsor’s checks, its error shapes and its whole route list', () => {
    expect(threat).not.toContain('and only then checks the allow-list');
    expect(threat).toContain('the allow-list is checked BEFORE the signature is verified');
    expect(threat).toContain('`GET /receipt-log/anchors`');
    expect(threat).toContain('The seller\'s routes answer `{"error": <code>}`');
    expect(threat).not.toContain('Every refusal answers with `{"error": "refused", "reason": <code>}`');
    expect(threat).toContain('401 `proxy_unauthorized`');
    // the sponsor-first flow is built, and its limits are kept
    expect(threat).not.toContain('Not built.');
    expect(threat).toContain('The sponsor-first wallet flow is built');
    expect(threat).toContain('`report_mismatch`');
  });

  it('keeps every security claim it had: the invariants and the actors are the same', () => {
    expect((threat.match(/^### 2\.\d+ /gm) ?? []).length).toBe(facts.n.actors);
    expect(threat).toContain("### 2.15 A sponsor that pays an owner's fees");
    expect(threat).toContain('exactly four calls on exactly the two trusted registry instances');
    expect(threat).toContain('invariant 48');
  });

  it('is what the docs say: the order, the report, the paid routes', () => {
    const api = textOf('public-service-api');
    expect(api).toContain('the allow-list is checked before the signature is');
    expect(api).toContain('report_mismatch');
    expect(textOf('threat-model')).toContain('no `GET /api/report`');
  });
});
