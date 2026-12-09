'use client';

import { NoticeCard, NoticePage, mrzLine } from '../components/NoticePage';
import { NoticeLinks } from '../components/NoticeLinks';
import '../styles/notice.css';

/**
 * The error boundary of every page below the layout. It never shows the error: not its message, not its stack, not its digest.
 * A visitor learns that a page failed and that the record on the chain is not affected by that, and can try again or leave.
 */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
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
          <NoticeLinks />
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
          mrz={[mrzLine('R<NOTISSUED<<UNCHANGED'), mrzLine('ERR<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<')]}
        />
      }
    />
  );
}
