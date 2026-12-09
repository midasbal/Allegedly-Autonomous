import Link from 'next/link';
import { DOCS_HREF, ENTER_APP_HREF } from '@/lib/site';
import { HeroField } from './HeroField';

/*
 * The headline is plain server-rendered text. Its reveal is CSS only (see hero.css), so the largest contentful paint
 * does not wait for any script and the text is present without one. "allegedly" arrives last and settles differently.
 */
export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <HeroField />

      <div className="hero__copy wrap">
        <p className="hero__chip mono">
          <span className="hero__chip-dot" aria-hidden="true" />
          Concordium testnet &middot; Base Sepolia &middot; mainnet read only
        </p>

        <h1 id="hero-title" className="hero__title display">
          <span className="hero__word" style={{ ['--i' as string]: 0 }}>
            Autonomous,
          </span>{' '}
          <span className="hero__word hero__word--hedge hedge" style={{ ['--i' as string]: 1 }}>
            allegedly.
          </span>
        </h1>

        <p className="hero__sub">
          Bind an AI agent&rsquo;s payment key to an identity-backed owner on Concordium, so every payment it
          makes resolves to someone accountable, with a receipt anyone can replay.
        </p>

        <div className="hero__actions">
          <Link href={ENTER_APP_HREF} className="btn btn--stamp">
            Enter app{' '}
            <span className="btn__arrow" aria-hidden="true">
              &rarr;
            </span>
          </Link>
          <Link href={DOCS_HREF} className="btn">
            Read the docs
          </Link>
        </div>

        <p className="hero__note mono">On testnet the identity is self-asserted. See the questions below.</p>
      </div>
    </section>
  );
}
