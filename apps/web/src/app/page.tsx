import { BuiltOn } from '@/components/BuiltOn';
import { Capabilities } from '@/components/Capabilities';
import { EnterApp } from '@/components/EnterApp';
import { Evidence } from '@/components/Evidence';
import { Faq } from '@/components/Faq';
import { Hero } from '@/components/hero/Hero';
import { HowItWorks } from '@/components/how/HowItWorks';
import { Problem } from '@/components/Problem';
import type { Metadata } from 'next';

// the title, description and cards of the landing page are the layout's; the page adds its own address
export const metadata: Metadata = { alternates: { canonical: '/' } };

export default function Home() {
  return (
    <>
      <Hero />
      <Problem />
      <HowItWorks />
      <Capabilities />
      <Evidence />
      <BuiltOn />
      <Faq />
      <EnterApp />
    </>
  );
}
