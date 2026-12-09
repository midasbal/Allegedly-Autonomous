import { getDocsFacts } from '@/lib/docs/facts';
import { GROUP_TITLE, inlineToText } from '@/lib/docs/model';
import { INTRODUCTION, NAV_ITEMS } from '@/lib/docs/nav';
import { getPage } from '@/lib/docs/pages';
import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from '@/lib/og';

// One preview image for the docs, with the title of the page it is for. The docs are generated at build time, and so are these.
export const alt = 'Allegedly Autonomous docs';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const dynamicParams = false;

export function generateStaticParams(): { slug: string }[] {
  return NAV_ITEMS.filter((n) => n.slug !== INTRODUCTION).map((n) => ({ slug: n.slug }));
}

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = getPage(slug, getDocsFacts());
  if (!page) return ogImage({ kicker: 'DOCS', title: 'Allegedly Autonomous docs', line: '', stamp: 'DOCS' });
  return ogImage({
    kicker: GROUP_TITLE[page.group].toUpperCase(),
    title: page.title,
    line: inlineToText(page.summary),
    stamp: 'DOCS',
  });
}
