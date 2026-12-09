import Link from 'next/link';
import { DOCS_HREF, ENTER_APP_HREF } from '@/lib/site';
import { HeroField } from './HeroField';

/*
 * The headline is plain server-rendered text. Its reveal is CSS only (see hero.css), so the largest contentful paint
 * does not wait for any script and the text is present without one. "allegedly" arrives last and settles differently.
 *
 * Layout: the copy on top, the stage (canvas and two exhibit labels) below it, so the dots never sit under the text
 * and the composition holds at every width.
 */
export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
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
          <Link href={ENTER_APP_HREF} className="btn btn--accent">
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

      <div className="hero__stage">
        <HeroField />
        <p className="hero__label hero__label--agent mono" aria-hidden="true">
          <span>EXHIBIT 01</span> The agent, loose
        </p>
        <p className="hero__label hero__label--owner mono" aria-hidden="true">
          <span>EXHIBIT 02</span> The owner, on record
        </p>
      </div>
    </section>
  );
}
