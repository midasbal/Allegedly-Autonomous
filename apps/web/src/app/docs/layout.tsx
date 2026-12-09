import type { ReactNode } from 'react';
import { DocsShell } from '@/components/docs/DocsShell';
import '../../styles/docs.css';

export default function DocsLayout({ children }: { children: ReactNode }) {
  return <DocsShell>{children}</DocsShell>;
}
