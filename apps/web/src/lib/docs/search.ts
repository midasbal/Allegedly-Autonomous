// The docs' search: an index built at build time (one entry per section of every page) and the function that ranks it in the
// browser. No service, no library: every word of the query must be in the entry, the title and the heading count more than the
// text, and the snippet is the part of the text round the first match.

import type { Group, Page } from './model';
import { sectionsOf } from './model';
import { hrefOf } from './nav';

export interface SearchEntry {
  slug: string;
  group: Group;
  page: string;
  heading: string | null;
  href: string;
  text: string;
}

const TEXT_CAP = 1600;

/** One entry per section of the page: its heading, its anchor and its text (cut at a cap so the index stays small). */
export function entriesOf(page: Page): SearchEntry[] {
  return sectionsOf(page).map((s) => ({
    slug: page.slug,
    group: page.group,
    page: page.title,
    heading: s.heading,
    href: s.id === null ? hrefOf(page.slug) : `${hrefOf(page.slug)}#${s.id}`,
    text: s.text.slice(0, TEXT_CAP),
  }));
}

export interface Hit {
  entry: SearchEntry;
  score: number;
  snippet: string;
}

const terms = (query: string): string[] =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);

function snippetOf(text: string, ts: readonly string[]): string {
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of ts) {
    const i = lower.indexOf(t);
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  if (at === -1) return text.slice(0, 120);
  const start = Math.max(0, at - 40);
  const cut = text.slice(start, start + 150);
  return `${start > 0 ? '…' : ''}${cut}${start + 150 < text.length ? '…' : ''}`;
}

export function search(entries: readonly SearchEntry[], query: string, limit = 12): Hit[] {
  const ts = terms(query);
  if (ts.length === 0) return [];
  const hits: Hit[] = [];
  for (const entry of entries) {
    const title = entry.page.toLowerCase();
    const heading = (entry.heading ?? '').toLowerCase();
    const text = entry.text.toLowerCase();
    let score = 0;
    let all = true;
    for (const t of ts) {
      const inTitle = title.includes(t);
      const inHeading = heading.includes(t);
      const inText = text.includes(t);
      if (!inTitle && !inHeading && !inText) {
        all = false;
        break;
      }
      score +=
        (inTitle ? 6 : 0) + (inHeading ? 8 : 0) + (inText ? 2 + Math.min(3, text.split(t).length - 2) : 0);
    }
    if (!all) continue;
    if (ts.length > 1 && text.includes(ts.join(' '))) score += 6;
    if (entry.heading === null) score += 1; // the page's own opening ranks a little above its sections on a tie
    hits.push({ entry, score, snippet: snippetOf(entry.text, ts) });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
