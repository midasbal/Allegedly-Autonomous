import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from '@/lib/og';
import { VERIFY_DESCRIPTION, VERIFY_TITLE } from '@/lib/app-meta';

// The preview of the verifier (/app/verify).
export const alt = 'Verify a receipt, live, in your browser';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function Image() {
  return ogImage({
    kicker: 'THE VERIFIER',
    title: VERIFY_TITLE,
    line: VERIFY_DESCRIPTION,
    stamp: 'REPLAYABLE',
  });
}
