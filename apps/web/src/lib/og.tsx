import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { clip } from './seo';
import { SITE_URL } from './site';

// The preview image of a link, drawn with next/og (built into Next, no dependency): the site's ink and paper, the yellow accent,
// the seal as hairline rings, a stamp, and the receipt's mono face. Flat fills only. The faces are read from the same npm
// packages the site uses (woff: the renderer cannot read woff2), at build time, because the images are generated then.

export const OG_SIZE = { width: 1200, height: 630 } as const;
export const OG_CONTENT_TYPE = 'image/png';

const INK = '#0d0d0b';
const PAPER = '#ece7dc';
const GRAPHITE = '#8c877c';
const GRAPHITE_SOFT = '#b0ab9f';
const LINE = '#2a2925';
const ACCENT = '#e8b931';

const face = (pkg: string, file: string): Buffer =>
  readFileSync(join(process.cwd(), 'node_modules', pkg, 'files', file));

let faces: { name: string; data: Buffer; weight: 400 | 500; style: 'normal' | 'italic' }[] | null = null;
function loadFaces() {
  faces ??= [
    {
      name: 'Mono',
      data: face('@fontsource/ibm-plex-mono', 'ibm-plex-mono-latin-400-normal.woff'),
      weight: 400,
      style: 'normal',
    },
    {
      name: 'Mono',
      data: face('@fontsource/ibm-plex-mono', 'ibm-plex-mono-latin-500-normal.woff'),
      weight: 500,
      style: 'normal',
    },
    {
      name: 'Serif',
      data: face('@fontsource/instrument-serif', 'instrument-serif-latin-400-italic.woff'),
      weight: 400,
      style: 'italic',
    },
  ];
  return faces;
}

export interface OgSpec {
  /** the tag above the title, in capitals */
  kicker: string;
  title: string;
  /** one or two sentences under the title */
  line: string;
  /** the word or words of the stamp */
  stamp: string;
}

const host = SITE_URL.replace(/^https?:\/\//, '');

function Seal() {
  const ticks = Array.from({ length: 72 }, (_, i) => i);
  return (
    <svg width="520" height="520" viewBox="-100 -100 200 200" fill="none" stroke={LINE} strokeWidth="0.9">
      <circle r="96" />
      <circle r="92" />
      <circle r="62" />
      <circle r="50" />
      <circle r="30" />
      {ticks.map((i) => {
        const a = (i / 72) * Math.PI * 2;
        const r2 = i % 6 === 0 ? 80 : i % 3 === 0 ? 85 : 88;
        return (
          <line
            key={i}
            x1={Math.sin(a) * 92}
            y1={-Math.cos(a) * 92}
            x2={Math.sin(a) * r2}
            y2={-Math.cos(a) * r2}
            strokeWidth={i % 6 === 0 ? 1.4 : 0.8}
          />
        );
      })}
      <path d="M -10 0 H 10 M 0 -10 V 10" />
      <circle cx="0" cy="-96" r="3.2" fill={ACCENT} stroke="none" />
    </svg>
  );
}

/** The image of a page. `spec.title` is the page's own title; everything else is the site's look. */
export function ogImage(spec: OgSpec): ImageResponse {
  const title = clip(spec.title, 64);
  const size = title.length <= 24 ? 92 : title.length <= 40 ? 72 : 56;
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        position: 'relative',
        background: INK,
        color: PAPER,
        fontFamily: 'Mono',
        overflow: 'hidden',
      }}
    >
      <div style={{ position: 'absolute', right: -90, bottom: -110, display: 'flex' }}>
        <Seal />
      </div>
      <div
        style={{
          position: 'absolute',
          top: 22,
          left: 22,
          right: 22,
          bottom: 22,
          border: `1px solid ${LINE}`,
          display: 'flex',
        }}
      />
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '62px 76px 58px',
          width: '100%',
          height: '100%',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 18 }}>
          <div
            style={{ display: 'flex', fontFamily: 'Serif', fontStyle: 'italic', fontSize: 52, color: PAPER }}
          >
            allegedly
          </div>
          <div style={{ display: 'flex', fontWeight: 500, fontSize: 22, letterSpacing: 7, color: PAPER }}>
            AUTONOMOUS
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', maxWidth: 800 }}>
          <div style={{ display: 'flex' }}>
            <div
              style={{
                display: 'flex',
                padding: '6px 14px',
                border: `2px solid ${ACCENT}`,
                color: ACCENT,
                fontSize: 21,
                fontWeight: 500,
                letterSpacing: 4,
              }}
            >
              {spec.kicker}
            </div>
          </div>
          <div
            style={{
              display: 'flex',
              marginTop: 26,
              fontSize: size,
              fontWeight: 500,
              lineHeight: 1.08,
              letterSpacing: -2,
              color: PAPER,
            }}
          >
            {title}
          </div>
          <div
            style={{ display: 'flex', marginTop: 26, fontSize: 25, lineHeight: 1.45, color: GRAPHITE_SOFT }}
          >
            {clip(spec.line, 150)}
          </div>
        </div>
        <div style={{ display: 'flex', fontSize: 20, letterSpacing: 3, color: GRAPHITE }}>{host}</div>
      </div>
      <div
        style={{
          position: 'absolute',
          right: 84,
          top: 76,
          display: 'flex',
          padding: '10px 22px',
          border: `4px solid ${ACCENT}`,
          color: ACCENT,
          fontSize: 30,
          fontWeight: 500,
          letterSpacing: 7,
          transform: 'rotate(-6deg)',
          background: INK,
        }}
      >
        {spec.stamp}
      </div>
    </div>,
    { ...OG_SIZE, fonts: loadFaces() },
  );
}
