import Link from 'next/link';
import { ENTER_APP_HREF, FOOTER_COLUMNS, FOOTER_LEGAL, FOOTER_SENTENCE, FOOTER_TAGLINE } from '@/lib/site';
import { Rule } from './Rule';
import { SealMark } from './SealMark';
import { Wordmark } from './Wordmark';

/**
 * The footer: a full-width block in the accent colour with ink text (paper text on ultramarine, see tokens.css).
 * A tagline and one sentence with an ink button, four link columns, a hairline, the small print, and the wordmark set
 * across the full width with the seal drawn flat beside it.
 */
export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap footer__top">
        <div className="footer__lead">
          <p className="footer__tagline display">{FOOTER_TAGLINE}</p>
          <p className="footer__sentence">{FOOTER_SENTENCE}</p>
          <Link href={ENTER_APP_HREF} className="btn btn--ink">
            Enter app{' '}
            <span className="btn__arrow" aria-hidden="true">
              &rarr;
            </span>
          </Link>
        </div>

        <nav className="footer__cols" aria-label="Footer">
          {FOOTER_COLUMNS.map((column) => (
            <div key={column.title} className="footer__col">
              <h2 className="footer__h mono">{column.title}</h2>
              <ul>
                {column.links.map((link) => (
                  <li key={link.label}>
                    {link.external ? (
                      <a href={link.href} target="_blank" rel="noopener noreferrer">
                        {link.network ? (
                          <span className="footer__dot" data-network={link.network} aria-hidden="true" />
                        ) : null}
                        {link.label}
                        <span className="visually-hidden"> (opens in a new tab)</span>
                      </a>
                    ) : (
                      <Link href={link.href}>{link.label}</Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>

      <div className="wrap">
        <Rule className="footer__rule" />
        <p className="footer__legal mono">{FOOTER_LEGAL}</p>
      </div>

      <div className="wrap footer__giant" aria-hidden="true">
        <div className="footer__mark">
          <Wordmark variant={1} />
          <SealMark className="footer__seal" size="1.5em" mark="var(--on-accent)" />
        </div>
      </div>
    </footer>
  );
}
