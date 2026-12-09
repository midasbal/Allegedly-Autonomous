import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from '@/lib/og';

// The preview of the landing page, and of any page that has no image of its own.
export const alt = 'Allegedly Autonomous: autonomy, with a paper trail';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function Image() {
  return ogImage({
    kicker: 'TESTNET PROTOTYPE',
    title: 'Autonomy, with a paper trail.',
    line: "Bind an agent's key to an owner on Concordium, and keep a receipt that anyone can replay.",
    stamp: 'ON THE RECORD',
  });
}
