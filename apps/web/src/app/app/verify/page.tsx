import type { Metadata } from 'next';
import { VerifierApp } from '@/components/app/VerifierApp';

export const metadata: Metadata = {
  title: 'Verify a receipt',
  description:
    'Paste a receipt or a dispute bundle and replay it live from a Concordium node, in your browser.',
};

export default function VerifyPage() {
  return (
    <div className="cf-page">
      <VerifierApp />
    </div>
  );
}
