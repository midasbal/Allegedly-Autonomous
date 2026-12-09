import { getDocsFacts } from '@/lib/docs/facts';
import { GROUP_TITLE, inlineToText } from '@/lib/docs/model';
import { INTRODUCTION } from '@/lib/docs/nav';
import { getPage } from '@/lib/docs/pages';
import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from '@/lib/og';

// The preview of /docs, the introduction.
export const alt = 'Allegedly Autonomous docs';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function Image() {
  const page = getPage(INTRODUCTION, getDocsFacts())!;
  return ogImage({
    kicker: GROUP_TITLE[page.group].toUpperCase(),
    title: page.title,
    line: inlineToText(page.summary),
    stamp: 'DOCS',
  });
}
