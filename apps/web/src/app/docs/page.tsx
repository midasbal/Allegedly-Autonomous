import type { Metadata } from 'next';
import { Placeholder } from '@/components/Placeholder';
import { REPO_FILE_BASE } from '@/lib/site';

// PLACEHOLDER ROUTE. It must not ship in the final version (listed in the round 1 notes).
export const metadata: Metadata = {
  title: 'Docs',
  robots: { index: false, follow: false },
};

export default function DocsPlaceholder() {
  return (
    <Placeholder
      tag="Route /docs"
      title="The docs are being written."
      body="Until they are here, the README and the threat model in the repository are the documentation."
      links={[
        { label: 'README', href: `${REPO_FILE_BASE}/README.md` },
        { label: 'Threat model', href: `${REPO_FILE_BASE}/spec/threat-model.md` },
      ]}
    />
  );
}
