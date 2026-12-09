'use client';

import { usePathname } from 'next/navigation';
import { LandingHeader } from './LandingHeader';

/**
 * The site's header. The landing page and the other site pages get the morphing header; the app (/app and below) has its own
 * bar, rendered by the app's layout, so this renders nothing there. (This file must not import app code: the landing page
 * stays free of the SDKs, and a test checks it.)
 */
export function Header() {
  const pathname = usePathname();
  if (pathname === '/app' || pathname.startsWith('/app/')) return null;
  return <LandingHeader />;
}
