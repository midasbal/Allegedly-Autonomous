import type { Metadata } from 'next';
import { PageView } from '@/components/docs/PageView';
import { getDocsFacts } from '@/lib/docs/facts';
import { inlineToText } from '@/lib/docs/model';
import { INTRODUCTION, hrefOf } from '@/lib/docs/nav';
import { pageMetadata } from '@/lib/seo';
import { getPage } from '@/lib/docs/pages';

const facts = getDocsFacts();
const page = getPage(INTRODUCTION, facts)!;

export const metadata: Metadata = pageMetadata({
  title: page.title,
  description: inlineToText(page.summary),
  path: hrefOf(INTRODUCTION),
});

export default function DocsIntroduction() {
  return <PageView page={page} facts={facts} />;
}
