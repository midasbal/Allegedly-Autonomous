import type { Metadata } from 'next';
import { VerifierApp } from '@/components/app/VerifierApp';
import { VERIFY_DESCRIPTION, VERIFY_TITLE } from '@/lib/app-meta';
import { pageMetadata } from '@/lib/seo';

export const metadata: Metadata = pageMetadata({
  title: VERIFY_TITLE,
  description: VERIFY_DESCRIPTION,
  path: '/app/verify',
});

export default function VerifyPage() {
  return (
    <div className="cf-page">
      <VerifierApp />
    </div>
  );
}
