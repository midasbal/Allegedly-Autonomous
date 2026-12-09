'use client';

import { NoticeCard, NoticePage, mrzLine } from '../components/NoticePage';
import { NoticeLinks } from '../components/NoticeLinks';
import { dot, grotesk, mono, serif } from './fonts';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/sections.css';
import '../styles/notice.css';

/**
 * The last boundary: an error in the root layout itself. It replaces the whole document, so it brings its own html and body, the
 * faces and the styles it needs, and nothing else of the site. Like the error page, it shows no detail of the error.
 */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const faces = [grotesk, serif, mono, dot].map((face) => face.variable).join(' ');
  return (
    <html lang="en" className={faces}>
      <body>
        <main id="main" className="nt-global">
          <NoticePage
            tag="NOTICE"
            status="SOMETHING FAILED"
            title="That one is on us."
            line="A page failed; the record did not. Try again."
            actions={
              <>
                <button type="button" className="btn btn--accent" onClick={() => reset()}>
                  Try again
                </button>
                <NoticeLinks plain />
              </>
            }
            card={
              <NoticeCard
                title="NOTICE"
                code="ERROR"
                kind="Resolution receipt. Not proof of anything."
                stamp={['NOT', 'ISSUED']}
                rows={[
                  { label: 'This page', value: 'did not load' },
                  { label: 'The record', value: 'unchanged' },
                  { label: 'Verdict', value: 'not issued', wide: true },
                ]}
                mrz={[
                  mrzLine('R<NOTISSUED<<UNCHANGED'),
                  mrzLine('ERR<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<'),
                ]}
              />
            }
          />
        </main>
      </body>
    </html>
  );
}
