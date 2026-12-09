import type { DocsFacts } from '../facts';
import type { Page } from '../model';
import { devPagesA } from './dev-a';
import { devPagesB } from './dev-b';

/** The Developer docs, every page. (The sidebar's order is in nav.ts.) */
export function developerPages(f: DocsFacts): Page[] {
  return [...devPagesA(f), ...devPagesB(f)];
}
