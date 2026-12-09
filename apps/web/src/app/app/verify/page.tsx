import type { Metadata } from 'next';
import Link from 'next/link';
import { Eyebrow } from '@/components/Eyebrow';
import { VerifierApp } from '@/components/app/VerifierApp';

export const metadata: Metadata = {
  title: 'Verify a receipt',
  description:
    'Paste a receipt or a dispute bundle and replay it live from a Concordium node, in your browser.',
};

export default function VerifyPage() {
  return (
    <section className="section app">
      <div className="wrap app__wrap">
        <Eyebrow tag="Verifier" label="No account needed" />
        <h1 className="app__title display">Verify a receipt.</h1>
        <p className="lede app__lede">
          Replay a receipt or a dispute bundle against Concordium, in this browser. Nothing is sent to us: the
          page reads the chain itself and derives the verdict again. A pass means the receipt agrees with the
          registries it names, not that those are the right registries. Want to make a receipt first? Walk the{' '}
          <Link href="/app">case file</Link>.
        </p>
        <VerifierApp />
      </div>
    </section>
  );
}
