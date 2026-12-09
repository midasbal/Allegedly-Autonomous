import type { Metadata } from 'next';

// What a link to the site says about itself: the name, the one-sentence description, and the metadata of a page (title and
// description of that page, its address, and the same two for a social card). The address is relative: the root layout's
// `metadataBase` (SITE_URL) makes it absolute. The preview image of each page is an `opengraph-image` route beside it.

export const SITE_NAME = 'Allegedly Autonomous';

export const SITE_DESCRIPTION =
  "Bind an AI agent's payment key to an identity-backed owner on Concordium, so every payment it makes resolves to someone accountable, with a receipt anyone can replay.";

/** The text cut at a word, to fit a card: it ends with an ellipsis, and never runs past `max` characters. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).replace(/[,;:.\s]+$/, '')}…`;
}

/** The metadata of one page: its own title and description, its canonical address, and the Open Graph and Twitter cards. */
export function pageMetadata(page: { title: string; description: string; path: string }): Metadata {
  const full = `${page.title} | ${SITE_NAME}`;
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: {
      type: 'website',
      siteName: SITE_NAME,
      title: full,
      description: page.description,
      url: page.path,
    },
    twitter: { card: 'summary_large_image', title: full, description: page.description },
  };
}
