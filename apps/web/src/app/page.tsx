import { BuiltOn } from '@/components/BuiltOn';
import { Capabilities } from '@/components/Capabilities';
import { EnterApp } from '@/components/EnterApp';
import { Evidence } from '@/components/Evidence';
import { Faq } from '@/components/Faq';
import { Hero } from '@/components/hero/Hero';
import { HowItWorks } from '@/components/how/HowItWorks';
import { Problem } from '@/components/Problem';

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
