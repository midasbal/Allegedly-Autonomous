import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from '@/lib/og';
import { APP_DESCRIPTION, APP_TITLE } from '@/lib/app-meta';

// The preview of the case file (/app).
export const alt = 'The case file: bind, pay, replay, revoke, be refused';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function Image() {
  return ogImage({ kicker: 'THE APP', title: APP_TITLE, line: APP_DESCRIPTION, stamp: 'REPLAYABLE' });
}
