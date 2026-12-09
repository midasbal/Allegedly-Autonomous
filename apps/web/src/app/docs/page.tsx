import type { Metadata } from 'next';
import { PageView } from '@/components/docs/PageView';
import { getDocsFacts } from '@/lib/docs/facts';
import { INTRODUCTION, hrefOf } from '@/lib/docs/nav';
import { getPage } from '@/lib/docs/pages';

const facts = getDocsFacts();
const page = getPage(INTRODUCTION, facts)!;

export const metadata: Metadata = {
  title: page.title,
  description: page.summary.replace(/[`*]|\]\([^)]*\)/g, '').replace(/\[/g, ''),
  alternates: { canonical: hrefOf(INTRODUCTION) },
};

export default function DocsIntroduction() {
  return <PageView page={page} facts={facts} />;
}
