import Link from 'next/link';
import { GITHUB_URL, REPO_FILE_BASE } from '@/lib/site';
import { Wordmark } from './Wordmark';

/** A placeholder footer: wordmark, GitHub, licence. To be designed later. */
export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap footer__row">
        <Link href="/" className="footer__brand" aria-label="Allegedly Autonomous, home">
          <Wordmark variant={1} />
        </Link>
        <ul className="footer__links mono">
          <li>
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
              GitHub<span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          </li>
          <li>
            <a href={`${REPO_FILE_BASE}/LICENSE`} target="_blank" rel="noopener noreferrer">
              MIT licence<span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          </li>
        </ul>
      </div>
    </footer>
  );
}
