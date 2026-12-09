import type { ReactNode } from 'react';
import { AppShell } from '@/components/app/AppShell';

// The app has its own bar, state and notifications; the site's header steps aside on these routes (components/Header.tsx).
export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
