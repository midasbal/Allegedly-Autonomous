import type { Metadata } from 'next';
import Link from 'next/link';
import { JourneyApp } from '@/components/app/JourneyApp';
import { Eyebrow } from '@/components/Eyebrow';

export const metadata: Metadata = {
  title: 'The case file',
  description:
    'Walk the whole lifecycle on testnet: bind an agent key to an owner, pay, replay the receipt, revoke, and be refused.',
};

export default function AppPage() {
  return (
    <section className="section app">
      <div className="wrap app__wrap">
        <Eyebrow tag="Case file" label="Testnet" />
        <h1 className="app__title display">The case file.</h1>
        <p className="lede app__lede">
          Eight steps, in order, with real wallets on Concordium testnet and Base Sepolia. Nothing here is a
          mock: each step leaves evidence you can check yourself. You will need the Concordium Browser Wallet
          with a testnet account, and MetaMask. Our sponsor pays the Concordium fees. Just want to check a
          receipt? Use the <Link href="/app/verify">verifier</Link>.
        </p>
        <JourneyApp />
      </div>
    </section>
  );
}
