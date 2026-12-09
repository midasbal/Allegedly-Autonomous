import { getDocsFacts, type DocsFacts } from '../facts';
import type { Page } from '../model';
import { NAV_ITEMS } from '../nav';
import { developerPages } from './developer';
import { userPages } from './user';

/** Every page of the docs, in the order of the sidebar, built from the facts. */
export function buildPages(f: DocsFacts = getDocsFacts()): Page[] {
  const all = [...userPages(f), ...developerPages(f)];
  return NAV_ITEMS.map((n) => {
    const page = all.find((p) => p.slug === n.slug);
    if (!page) throw new Error(`the docs have no page for the sidebar entry "${n.slug}"`);
    return page;
  });
}

export function getPage(slug: string, f: DocsFacts = getDocsFacts()): Page | undefined {
  return buildPages(f).find((p) => p.slug === slug);
}
