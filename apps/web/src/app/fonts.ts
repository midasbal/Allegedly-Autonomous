import localFont from 'next/font/local';

// The four faces of the brand, self-hosted from npm packages (@fontsource). Nothing is requested from a font service,
// at build time or at run time. Each face exposes one CSS variable that the tokens in styles/tokens.css use.
//
// next/font reads these options at compile time, so every path must be a plain string literal.
// adjustFontFallback gives the fallback face the metrics of the real one, so the swap does not move the layout.

export const grotesk = localFont({
  src: [
    {
      path: '../../node_modules/@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2',
      weight: '400 900',
      style: 'normal',
    },
  ],
  variable: '--font-grotesk',
  display: 'swap',
  adjustFontFallback: 'Arial',
});

export const serif = localFont({
  src: [
    {
      path: '../../node_modules/@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2',
      weight: '400',
      style: 'italic',
    },
  ],
  variable: '--font-serif',
  display: 'swap',
  adjustFontFallback: 'Times New Roman',
});

export const mono = localFont({
  src: [
    {
      path: '../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2',
      weight: '400',
      style: 'normal',
    },
    {
      path: '../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2',
      weight: '500',
      style: 'normal',
    },
  ],
  variable: '--font-mono',
  display: 'swap',
  adjustFontFallback: false,
  fallback: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
});

export const dot = localFont({
  src: [
    {
      path: '../../node_modules/@fontsource-variable/doto/files/doto-latin-wght-normal.woff2',
      weight: '100 900',
      style: 'normal',
    },
  ],
  variable: '--font-dot',
  display: 'swap',
  adjustFontFallback: false,
  fallback: ['ui-monospace', 'Menlo', 'monospace'],
  // the dot-matrix face is used only for large numerals; do not preload it
  preload: false,
});
