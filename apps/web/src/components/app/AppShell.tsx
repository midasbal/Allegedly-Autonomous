'use client';

import type { ReactNode } from 'react';
import { AppBar } from './AppBar';
import { CaseProvider } from './case-context';
import { NotifyProvider } from './notify';

/**
 * Everything under /app: the notification system, the case state (kept while the visitor moves between the case file and the
 * verifier, so the wallets stay connected), the app's one bar, and the page.
 */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <NotifyProvider>
      <CaseProvider>
        <AppBar />
        <div className="app-main">{children}</div>
      </CaseProvider>
    </NotifyProvider>
  );
}
