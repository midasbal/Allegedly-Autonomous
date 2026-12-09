import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
import { MotionProvider } from '@/components/MotionProvider';
import { dot, grotesk, mono, serif } from './fonts';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/header.css';
import '../styles/hero.css';
import '../styles/how.css';
import '../styles/sections.css';
import '../styles/brand.css';

const description =
  "Bind an AI agent's payment key to an identity-backed owner on Concordium, so every payment it makes resolves to someone accountable, with a receipt anyone can replay.";

export const metadata: Metadata = {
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

export default function RootLayout({ children }: { children: ReactNode }) {
  const faces = [grotesk, serif, mono, dot].map((face) => face.variable).join(' ');
  return (
    <html lang="en" className={faces}>
      <body>
        {/* without script, a reveal must never hide its content */}
        <noscript>
          <style>{'.reveal{opacity:1!important;transform:none!important;filter:none!important}'}</style>
        </noscript>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <MotionProvider>
          <Header />
          <main id="main">{children}</main>
          <Footer />
        </MotionProvider>
      </body>
    </html>
  );
}
