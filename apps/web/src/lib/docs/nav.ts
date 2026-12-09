// The docs' sidebar: two groups, every item its own page at /docs/<slug> (the introduction is /docs itself). The order here is the
// order of the sidebar and of the previous and next cards. A test checks that every entry has a page with the same title.

import { GROUP_TITLE, type Group } from './model';

export interface NavItem {
  slug: string;
  group: Group;
  title: string;
}

export const INTRODUCTION = 'introduction';

export const NAV_ITEMS: readonly NavItem[] = [
  { slug: INTRODUCTION, group: 'user', title: 'Introduction' },
  { slug: 'how-it-works', group: 'user', title: 'How it works' },
  { slug: 'try-it', group: 'user', title: 'Try it' },
  { slug: 'reading-a-receipt', group: 'user', title: 'Reading a receipt' },
  { slug: 'verifying-a-receipt', group: 'user', title: 'Verifying a receipt' },
  { slug: 'refusals-explained', group: 'user', title: 'Refusals explained' },
  { slug: 'safety-and-limits', group: 'user', title: 'Safety and limits' },
  { slug: 'glossary', group: 'user', title: 'Glossary' },
  { slug: 'architecture', group: 'dev', title: 'Architecture' },
  { slug: 'running-locally', group: 'dev', title: 'Running locally' },
  { slug: 'receipt-format-v2', group: 'dev', title: 'Receipt format v2' },
  { slug: 'registries-and-addresses', group: 'dev', title: 'Registries and addresses' },
  { slug: 'the-gate', group: 'dev', title: 'The gate' },
  { slug: 'command-line-verifier', group: 'dev', title: 'Command line verifier' },
  { slug: 'mcp-server', group: 'dev', title: 'MCP server' },
  { slug: 'public-service-api', group: 'dev', title: 'Public service API' },
  { slug: 'threat-model', group: 'dev', title: 'Threat model' },
  { slug: 'evidence', group: 'dev', title: 'Evidence' },
];

export const NAV_GROUPS: readonly { group: Group; title: string; items: readonly NavItem[] }[] = (
  ['user', 'dev'] as const
).map((group) => ({ group, title: GROUP_TITLE[group], items: NAV_ITEMS.filter((i) => i.group === group) }));

/** The address of a page: the introduction is /docs. */
export const hrefOf = (slug: string): string => (slug === INTRODUCTION ? '/docs' : `/docs/${slug}`);

export function neighbours(slug: string): { prev: NavItem | null; next: NavItem | null } {
  const i = NAV_ITEMS.findIndex((n) => n.slug === slug);
  return { prev: i > 0 ? (NAV_ITEMS[i - 1] ?? null) : null, next: NAV_ITEMS[i + 1] ?? null };
}
