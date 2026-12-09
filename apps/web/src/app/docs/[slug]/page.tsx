import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageView } from '@/components/docs/PageView';
import { getDocsFacts } from '@/lib/docs/facts';
import { inlineToText } from '@/lib/docs/model';
import { INTRODUCTION, NAV_ITEMS, hrefOf } from '@/lib/docs/nav';
import { getPage } from '@/lib/docs/pages';
import { pageMetadata } from '@/lib/seo';

// Every docs page is generated at build time; a slug that is not in the sidebar is a 404.
export const dynamicParams = false;

export function generateStaticParams(): { slug: string }[] {
  return NAV_ITEMS.filter((n) => n.slug !== INTRODUCTION).map((n) => ({ slug: n.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const page = getPage(slug);
  if (!page) return {};
  return pageMetadata({ title: page.title, description: inlineToText(page.summary), path: hrefOf(slug) });
}

export default async function DocsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (slug === INTRODUCTION) notFound();
  const facts = getDocsFacts();
  const page = getPage(slug, facts);
  if (!page) notFound();
  return <PageView page={page} facts={facts} />;
}
