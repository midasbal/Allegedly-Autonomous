import localFont from 'next/font/local';

// Two alternatives for each role, loaded only on /brand so that the landing page carries none of them.
// Same source: npm packages (@fontsource), self-hosted. Paths must be string literals (next/font reads them at compile time).

export const altGroteskA = localFont({
  src: [
    {
      path: '../../../node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2',
      weight: '200 800',
      style: 'normal',
    },
  ],
  variable: '--alt-grotesk-a',
  display: 'swap',
});

export const altGroteskB = localFont({
  src: [
    {
      path: '../../../node_modules/@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2',
      weight: '300 700',
      style: 'normal',
    },
  ],
  variable: '--alt-grotesk-b',
  display: 'swap',
});

export const altSerifA = localFont({
  src: [
    {
      path: '../../../node_modules/@fontsource-variable/fraunces/files/fraunces-latin-wght-italic.woff2',
      weight: '100 900',
      style: 'italic',
    },
  ],
  variable: '--alt-serif-a',
  display: 'swap',
});

export const altSerifB = localFont({
  src: [
    {
      path: '../../../node_modules/@fontsource/newsreader/files/newsreader-latin-400-italic.woff2',
      weight: '400',
      style: 'italic',
    },
  ],
  variable: '--alt-serif-b',
  display: 'swap',
});

export const altMonoA = localFont({
  src: [
    {
      path: '../../../node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2',
      weight: '100 800',
      style: 'normal',
    },
  ],
  variable: '--alt-mono-a',
  display: 'swap',
});

export const altMonoB = localFont({
  src: [
    {
      path: '../../../node_modules/@fontsource-variable/martian-mono/files/martian-mono-latin-wght-normal.woff2',
      weight: '100 800',
      style: 'normal',
    },
  ],
  variable: '--alt-mono-b',
  display: 'swap',
});

export const altDotA = localFont({
  src: [
    {
      path: '../../../node_modules/@fontsource/silkscreen/files/silkscreen-latin-400-normal.woff2',
      weight: '400',
      style: 'normal',
    },
  ],
  variable: '--alt-dot-a',
  display: 'swap',
});

export const altDotB = localFont({
  src: [
    {
      path: '../../../node_modules/@fontsource/tiny5/files/tiny5-latin-400-normal.woff2',
      weight: '400',
      style: 'normal',
    },
  ],
  variable: '--alt-dot-b',
  display: 'swap',
});
