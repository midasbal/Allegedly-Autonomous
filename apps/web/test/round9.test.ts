import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ErrorPage from '../src/app/error';
import { NoticeLinks } from '../src/components/NoticeLinks';
import { mrzLine } from '../src/components/NoticePage';
import { SITE_NAME, clip, pageMetadata } from '../src/lib/seo';
import { SITE_URL } from '../src/lib/site';

// Round 9: the 404, the error pages and the Open Graph previews. The real status of the 404 and the images themselves are checked
// in the browser harness (they need a running server); what a unit can pin is here: what the error page never shows, what each
// page and image route is wired to, and that nothing new was added to the dependencies.
const web = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(join(web, p), 'utf8');
const DASH = String.fromCharCode(0x2014);

describe('the error page', () => {
  const secret = 'SECRET-DETAIL-4242';
  const error = Object.assign(new Error(`boom ${secret}`), { digest: 'digest-9f3a' });
  const html = renderToStaticMarkup(createElement(ErrorPage, { error, reset: () => undefined }));

  it('says that a page failed and that the record did not, and offers Try again and the ways back', () => {
    expect(html).toContain('That one is on us.');
    expect(html).toContain('A page failed; the record did not. Try again.');
    expect(html).toContain('Try again');
    for (const href of ['/app', '/', '/app/verify', '/docs']) expect(html, href).toContain(`href="${href}"`);
    expect(html).toContain('NOT');
    expect(html).toContain('ISSUED');
  });

  it('shows nothing of the error: not its message, not its stack, not its digest', () => {
    expect(html).not.toContain(secret);
    expect(html).not.toContain('digest-9f3a');
    expect(html).not.toMatch(/boom|stack|TypeError|at .*\(.*:\d+:\d+\)/);
    // and the code that renders it never reads those fields
    for (const file of ['src/app/error.tsx', 'src/app/global-error.tsx'])
      expect(read(file), file).not.toMatch(/\berror\.(message|stack|digest|name)\b|\{\s*error\s*\}/);
  });

  it('has a boundary for the document itself, with its own html and body, the faces and the styles it needs', () => {
    const source = read('src/app/global-error.tsx');
    expect(source).toContain("'use client'");
    expect(source).toContain('<html lang="en"');
    expect(source).toContain('<body>');
    expect(source).toContain('<NoticeLinks plain />');
    for (const css of ['tokens', 'base', 'sections', 'notice'])
      expect(source).toContain(`../styles/${css}.css`);
  });
});

describe('the ways back from a notice', () => {
  it('are the same four, as links of the router or as plain anchors for the document-level page', () => {
    const links = renderToStaticMarkup(createElement(NoticeLinks));
    const plain = renderToStaticMarkup(createElement(NoticeLinks, { plain: true }));
    for (const html of [links, plain]) {
      expect([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual([
        '/app',
        '/',
        '/app/verify',
        '/docs',
      ]);
      for (const label of ['Open the app', 'Home', 'Verify a receipt', 'Docs'])
        expect(html, label).toContain(label);
    }
    // the app is the one filled button, in the accent
    expect(links.match(/btn--accent/g)?.length).toBe(1);
  });

  it('give a card line of exactly 44 characters, of the characters the passport format uses', () => {
    for (const line of [
      mrzLine('R<NOTFOUND<<NOTONTHERECORD'),
      mrzLine('404'),
      mrzLine('a very long line that is cut'.repeat(4)),
    ]) {
      expect(line).toHaveLength(44);
      expect(line).toMatch(/^[A-Z0-9<]{44}$/);
    }
  });
});

describe('the 404', () => {
  const source = read('src/app/not-found.tsx');

  it('is one page for every unknown route: the root not-found, with a stamp, one dry line and the docs search', () => {
    expect(existsSync(join(web, 'src/app/not-found.tsx'))).toBe(true);
    expect(source).toContain("stamp={['NOT ON THE', 'RECORD']}");
    expect(source).toContain(
      'Nothing was ever recorded at this address. Think witness statement, not rumour.',
    );
    expect(source).toContain('robots: { index: false }');
    const actions = read('src/components/NotFoundActions.tsx');
    expect(actions).toContain('Search the docs');
    expect(actions).toContain('<SearchDialog');
    expect(actions).toContain('<NoticeLinks />');
    // an unknown docs slug is a 404 too: the docs page asks for it and generates no others
    const docs = read('src/app/docs/[slug]/page.tsx');
    expect(docs).toContain('dynamicParams = false');
    expect(docs).toContain('notFound()');
    // no other file of the app defines a not-found that would hide it
    for (const p of ['src/app/app/not-found.tsx', 'src/app/docs/not-found.tsx'])
      expect(existsSync(join(web, p)), p).toBe(false);
  });

  it('reads the address in the browser only, so the prerendered page and the hydrated one are the same markup', () => {
    const actions = read('src/components/NotFoundActions.tsx');
    expect(actions).toContain('useSyncExternalStore');
    expect(actions).not.toContain('usePathname');
    expect(actions).toContain("() => ''");
  });
});

describe('the notice styles', () => {
  const css = read('src/styles/notice.css');

  it('use flat fills, move only when motion is welcome, and have no em dash', () => {
    expect(css).not.toMatch(/gradient\s*\(/i);
    expect(css.includes(DASH)).toBe(false);
    // every animation is declared inside the no-preference query: with reduced motion, nothing is animated
    const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/, '');
    expect(outside).not.toMatch(/animation\s*:/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)/);
    expect(css).toContain('@keyframes nt-stamp');
  });
});

describe('the Open Graph previews', () => {
  const segments: [string, string][] = [
    ['src/app/opengraph-image.tsx', 'the landing page'],
    ['src/app/app/opengraph-image.tsx', 'the app'],
    ['src/app/app/verify/opengraph-image.tsx', 'the verifier'],
    ['src/app/docs/opengraph-image.tsx', 'the docs'],
    ['src/app/docs/[slug]/opengraph-image.tsx', 'every docs page'],
  ];

  it('has an image route for the landing page, the app, the verifier and the docs, 1200 by 630, as PNG', () => {
    for (const [file, what] of segments) {
      const source = read(file);
      expect(source, what).toContain('export const size = OG_SIZE');
      expect(source, what).toContain('export const contentType = OG_CONTENT_TYPE');
      expect(source, what).toContain('export const alt =');
      expect(source, what).toContain('ogImage(');
    }
    const og = read('src/lib/og.tsx');
    expect(og).toContain("from 'next/og'");
    expect(og).toContain('width: 1200, height: 630');
    expect(og).toContain("'image/png'");
    // the docs' image carries the page's own title
    expect(read('src/app/docs/[slug]/opengraph-image.tsx')).toContain('title: page.title');
  });

  it('is drawn in the site’s own look, from faces the site already ships, and adds no dependency', () => {
    const og = read('src/lib/og.tsx');
    for (const colour of ['#0d0d0b', '#ece7dc', '#e8b931']) expect(og).toContain(colour);
    expect(og).not.toMatch(/gradient\s*\(/i);
    for (const file of ['ibm-plex-mono-latin-400-normal.woff', 'ibm-plex-mono-latin-500-normal.woff'])
      expect(existsSync(join(web, 'node_modules/@fontsource/ibm-plex-mono/files', file)), file).toBe(true);
    expect(
      existsSync(
        join(web, 'node_modules/@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff'),
      ),
    ).toBe(true);
    expect(og).toContain('SITE_URL');
    const pkg = JSON.parse(read('package.json')) as { dependencies?: Record<string, string> };
    for (const name of Object.keys(pkg.dependencies ?? {}))
      expect(name, name).not.toMatch(/satori|@vercel\/og|sharp|canvas/);
  });

  it('gives each page its own title and description, its address, and the cards, with SITE_URL as the base', () => {
    const m = pageMetadata({ title: 'The case file', description: 'A description.', path: '/app' });
    expect(m.title).toBe('The case file');
    expect(m.alternates).toEqual({ canonical: '/app' });
    expect(m.openGraph).toMatchObject({
      type: 'website',
      siteName: SITE_NAME,
      title: `The case file | ${SITE_NAME}`,
      description: 'A description.',
      url: '/app',
    });
    expect(m.twitter).toMatchObject({ card: 'summary_large_image', title: `The case file | ${SITE_NAME}` });
    expect(read('src/app/layout.tsx')).toContain('metadataBase: new URL(SITE_URL)');
    expect(read('src/app/layout.tsx')).toContain("card: 'summary_large_image'");
    for (const file of [
      'src/app/app/page.tsx',
      'src/app/app/verify/page.tsx',
      'src/app/docs/page.tsx',
      'src/app/docs/[slug]/page.tsx',
    ])
      expect(read(file), file).toContain('pageMetadata(');
    expect(read('src/app/page.tsx')).toContain("canonical: '/'");
    expect(SITE_URL).toBe('https://allegedly-autonomous.vercel.app');
  });

  it('cuts a long line at a word', () => {
    expect(clip('short', 20)).toBe('short');
    const cut = clip('one two three four five six seven eight nine ten', 20);
    expect(cut.length).toBeLessThanOrEqual(20);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toMatch(/\s…$/);
  });
});

describe('what this round wrote', () => {
  it('has no em dash and no gradient in a new file', () => {
    for (const file of [
      'src/components/NoticePage.tsx',
      'src/components/NoticeLinks.tsx',
      'src/components/NotFoundActions.tsx',
      'src/app/not-found.tsx',
      'src/app/error.tsx',
      'src/app/global-error.tsx',
      'src/lib/og.tsx',
      'src/lib/seo.ts',
      'src/lib/app-meta.ts',
    ]) {
      const text = read(file);
      expect(text.includes(DASH), file).toBe(false);
      expect(text, file).not.toMatch(/gradient\s*\(/i);
    }
  });

  it('keeps the decorative seals of the app free of ring text (the notice pages draw none)', () => {
    expect(read('src/components/NoticePage.tsx')).not.toContain('SealMark');
    expect(resolve(web)).toContain('apps/web');
  });
});
