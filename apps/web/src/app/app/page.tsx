import type { Metadata } from 'next';
import { CaseView } from '@/components/app/CaseView';
import { APP_DESCRIPTION, APP_TITLE } from '@/lib/app-meta';
import { pageMetadata } from '@/lib/seo';

export const metadata: Metadata = pageMetadata({
  title: APP_TITLE,
  description: APP_DESCRIPTION,
  path: '/app',
});

export default function AppPage() {
  return (
    <div className="cf-page">
      <h1 className="visually-hidden">The case file</h1>
      <CaseView />
    </div>
  );
}
