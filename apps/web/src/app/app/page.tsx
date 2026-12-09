import type { Metadata } from 'next';
import { CaseView } from '@/components/app/CaseView';

export const metadata: Metadata = {
  title: 'The case file',
  description:
    'Walk the whole lifecycle on testnet: bind an agent key to an owner, pay, replay the receipt, revoke, and be refused.',
};

export default function AppPage() {
  return (
    <div className="cf-page">
      <h1 className="visually-hidden">The case file</h1>
      <CaseView />
    </div>
  );
}
