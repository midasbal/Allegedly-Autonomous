// The docs' content model. Each page is written once, as data; that one source renders the page, makes its Markdown ("Copy as
// Markdown"), its search entries and its "On this page" list, and it is what the tests crawl. No MDX and no extra dependency.
//
// Inline text is a small subset of Markdown: `code`, **bold**, and [text](href). Nothing else, so the Markdown of a page is its text.

import { SITE_URL } from '../site';

export type Group = 'user' | 'dev';

export const GROUP_TITLE: Record<Group, string> = { user: 'User docs', dev: 'Developer docs' };

/** The named visuals and widgets a page can hold (the components are in components/docs/Visuals.tsx). */
export type VisualName =
  | 'lifecycle'
  | 'architecture'
  | 'receipt-labelled'
  | 'receipt-pair'
  | 'live-replay'
  | 'refusal-table'
  | 'check-table'
  | 'stats'
  | 'live-limits'
  | 'app-steps';

export type Callout = 'note' | 'limit' | 'proof';

export type Block =
  | { t: 'h2'; text: string; id?: string }
  | { t: 'h3'; text: string; id?: string }
  | { t: 'p'; text: string }
  | { t: 'ul'; items: readonly string[] }
  | { t: 'ol'; items: readonly string[] }
  | { t: 'table'; head: readonly string[]; rows: readonly (readonly string[])[]; caption?: string }
  | { t: 'code'; lang: 'bash' | 'json' | 'text' | 'ts'; code: string; title?: string }
  | { t: 'callout'; kind: Callout; title: string; text: string }
  | { t: 'cards'; items: readonly { title: string; text: string; href: string }[] }
  | { t: 'visual'; name: VisualName; label: string; md: string }
  | { t: 'source'; files: readonly string[] };

export interface Page {
  slug: string;
  group: Group;
  title: string;
  summary: string;
  blocks: readonly Block[];
}

// ---- headings ----

export const slugify = (text: string): string =>
  text
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export interface Heading {
  level: 2 | 3;
  id: string;
  text: string;
}

/** The page's h2 and h3 headings with their ids (the id given, else the slug of the text; repeats get -2, -3). */
export function headingsOf(page: Page): Heading[] {
  const seen = new Map<string, number>();
  const out: Heading[] = [];
  for (const block of page.blocks) {
    if (block.t !== 'h2' && block.t !== 'h3') continue;
    const base = block.id ?? slugify(inlineToText(block.text));
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({
      level: block.t === 'h2' ? 2 : 3,
      id: n === 1 ? base : `${base}-${n}`,
      text: inlineToText(block.text),
    });
  }
  return out;
}

/** For each block of the page: its heading (and, for an h2, its number from one), or null for a block that is not a heading. */
export function blockHeadings(page: Page): ({ head: Heading; number: number } | null)[] {
  const heads = headingsOf(page);
  let h = 0;
  let n = 0;
  return page.blocks.map((b) => {
    if (b.t !== 'h2' && b.t !== 'h3') return null;
    const head = heads[h++]!;
    if (b.t === 'h2') n += 1;
    return { head, number: b.t === 'h2' ? n : 0 };
  });
}

// ---- inline ----

export type InlineNode =
  | { k: 'text'; text: string }
  | { k: 'code'; text: string }
  | { k: 'bold'; text: string }
  | { k: 'link'; text: string; href: string };

const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function parseInline(text: string): InlineNode[] {
  const out: InlineNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ k: 'text', text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ k: 'code', text: m[1] });
    else if (m[2] !== undefined) out.push({ k: 'bold', text: m[2] });
    else out.push({ k: 'link', text: m[3] ?? '', href: m[4] ?? '' });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ k: 'text', text: text.slice(last) });
  return out;
}

/** The text without its markup. */
export const inlineToText = (text: string): string =>
  parseInline(text)
    .map((n) => n.text)
    .join('');

/** Every link of an inline string. */
export const linksOf = (text: string): string[] =>
  parseInline(text).flatMap((n) => (n.k === 'link' ? [n.href] : []));

// ---- Markdown ----

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/**
 * The page as clean Markdown. A visual becomes a short text description. A link to another page of the site is absolute
 * (`SITE_URL`), because the Markdown is read away from the site.
 */
export function toMarkdown(page: Page, origin: string = SITE_URL): string {
  const abs = (text: string): string =>
    text.replace(/\]\((\/[^)\s]*)\)/g, (_m, path: string) => `](${origin}${path})`);
  const out: string[] = [`# ${page.title}`, '', abs(page.summary), ''];
  for (const b of page.blocks) {
    switch (b.t) {
      case 'h2':
        out.push(`## ${inlineToText(b.text)}`, '');
        break;
      case 'h3':
        out.push(`### ${inlineToText(b.text)}`, '');
        break;
      case 'p':
        out.push(abs(b.text), '');
        break;
      case 'ul':
        out.push(...b.items.map((i) => `- ${abs(i)}`), '');
        break;
      case 'ol':
        out.push(...b.items.map((i, n) => `${n + 1}. ${abs(i)}`), '');
        break;
      case 'table':
        out.push(
          `| ${b.head.map(cell).join(' | ')} |`,
          `| ${b.head.map(() => '---').join(' | ')} |`,
          ...b.rows.map((r) => `| ${r.map((c) => cell(abs(c))).join(' | ')} |`),
          '',
        );
        break;
      case 'code':
        out.push(`\`\`\`${b.lang === 'text' ? '' : b.lang}`, b.code.replace(/\n$/, ''), '```', '');
        break;
      case 'callout':
        out.push(`> **${b.title}.** ${abs(b.text)}`, '');
        break;
      case 'cards':
        out.push(...b.items.map((i) => `- [${i.title}](${origin}${i.href}): ${abs(i.text)}`), '');
        break;
      case 'visual':
        out.push(`> **${b.label}** (a diagram on the page). ${abs(b.md)}`, '');
        break;
      case 'source':
        out.push('Source files:', '', ...b.files.map((f) => `- \`${f}\``), '');
        break;
    }
  }
  return `${out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`;
}

// ---- plain text (the search index, the number check) ----

/** The text of a block, markup removed, one string. A table is its cells, a code block its code. */
export function blockText(b: Block): string {
  switch (b.t) {
    case 'h2':
    case 'h3':
    case 'p':
      return inlineToText(b.text);
    case 'ul':
    case 'ol':
      return b.items.map(inlineToText).join(' ');
    case 'table':
      return [...b.head, ...b.rows.flat()].map(inlineToText).join(' ');
    case 'code':
      return b.code;
    case 'callout':
      return `${b.title}. ${inlineToText(b.text)}`;
    case 'cards':
      return b.items.map((i) => `${i.title} ${inlineToText(i.text)}`).join(' ');
    case 'visual':
      return `${b.label}. ${inlineToText(b.md)}`;
    case 'source':
      return b.files.join(' ');
  }
}

/** The page cut at its h2 headings, for search: each section has its heading, its anchor and its text. */
export interface Section {
  heading: string | null;
  id: string | null;
  text: string;
}

export function sectionsOf(page: Page): Section[] {
  const heads = headingsOf(page);
  const sections: Section[] = [{ heading: null, id: null, text: `${page.summary}` }];
  let h = 0;
  for (const b of page.blocks) {
    if (b.t === 'h2' || b.t === 'h3') {
      const head = heads[h++]!;
      if (b.t === 'h2') sections.push({ heading: head.text, id: head.id, text: '' });
      else sections.at(-1)!.text += ` ${head.text}`;
      continue;
    }
    if (b.t === 'code') {
      // a command or a field is worth finding: the start of the code is searchable, the rest of a long output is not
      sections.at(-1)!.text += ` ${b.title ?? ''} ${b.code.slice(0, 400)}`;
      continue;
    }
    sections.at(-1)!.text += ` ${blockText(b)}`;
  }
  return sections.map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ').trim() }));
}
