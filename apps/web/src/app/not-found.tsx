import type { Metadata } from 'next';
import { AskedAddress, NotFoundActions } from '@/components/NotFoundActions';
import { NoticeCard, NoticePage, mrzLine } from '@/components/NoticePage';
import '../styles/docs.css';
import '../styles/notice.css';

// Every route that does not exist ends here, with a real 404 status: an unknown page, an unknown /docs/<slug>, an unknown /app/...
export const metadata: Metadata = {
  title: 'Not on the record',
  description: 'There is no page at this address.',
  robots: { index: false },
};

export default function NotFound() {
  return (
    <NoticePage
      tag="NOTICE"
      status="HTTP 404"
      title="No such page."
      line="Nothing was ever recorded at this address. Think witness statement, not rumour."
      actions={<NotFoundActions />}
      card={
        <NoticeCard
          title="NOTICE"
          code="404"
          kind="Resolution receipt. Not proof of a page."
          stamp={['NOT ON THE', 'RECORD']}
          rows={[
            { label: 'Address', value: <AskedAddress />, wide: true },
            { label: 'On the record', value: 'none' },
            { label: 'Verdict', value: 'not found' },
          ]}
          mrz={[
            mrzLine('R<NOTFOUND<<NOTONTHERECORD'),
            mrzLine('404<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<'),
          ]}
        />
      }
    />
  );
}
