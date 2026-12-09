import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { BackToTop } from '@/components/BackToTop';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
import { MotionProvider } from '@/components/MotionProvider';
import { SITE_URL } from '@/lib/site';
import { dot, grotesk, mono, serif } from './fonts';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/header.css';
import '../styles/hero.css';
import '../styles/how.css';
import '../styles/sections.css';
import '../styles/footer.css';
import '../styles/app.css';

const description =
  "Bind an AI agent's payment key to an identity-backed owner on Concordium, so every payment it makes resolves to someone accountable, with a receipt anyone can replay.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: 'Allegedly Autonomous', template: '%s | Allegedly Autonomous' },
  description,
  applicationName: 'Allegedly Autonomous',
  openGraph: {
    type: 'website',
    siteName: 'Allegedly Autonomous',
    title: 'Allegedly Autonomous',
    description,
  },
};

export const viewport: Viewport = {
  themeColor: '#0d0d0b',
  colorScheme: 'dark',
  width: 'device-width',
  initialScale: 1,
};

// without script, nothing that is revealed by motion may stay hidden
const NOSCRIPT_STYLE =
  '.reveal,.mask__inner,.rule-draw,.pay__type,.pay__redact{opacity:1!important;transform:none!important;filter:none!important;clip-path:none!important}.pay__stamp{opacity:1!important;transform:rotate(-8deg)!important}';

export default function RootLayout({ children }: { children: ReactNode }) {
  const faces = [grotesk, serif, mono, dot].map((face) => face.variable).join(' ');
  return (
    <html lang="en" className={faces}>
      <body>
        <noscript>
          <style>{NOSCRIPT_STYLE}</style>
        </noscript>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <MotionProvider>
          <Header />
          <main id="main" tabIndex={-1}>
            {children}
          </main>
          <Footer />
          <BackToTop />
        </MotionProvider>
      </body>
    </html>
  );
}
