import { useId } from 'react';

type Props = {
  /** CSS size of the square mark */
  size?: string;
  className?: string;
  /** the colour of the single index mark; the rest of the seal is currentColor */
  mark?: string;
  /**
   * the text set around the ring. An empty string draws the seal without words: a decorative seal that is not part of a card
   * (the stage's watermark, the notice's impression, the empty dossier) must not carry a legible line that reads as stray text.
   */
  text?: string;
};

/**
 * The seal drawn flat, as an SVG: concentric hairline rings, tick marks, text on a circle, a cross at the centre and one
 * index mark. No fill, no glow. It is the same figure the hero draws on its canvas, for use as a watermark and in the
 * footer. It takes its colour from `currentColor`.
 */
export function SealMark({
  size = '12rem',
  className,
  mark = 'var(--accent)',
  text = 'ALLEGEDLY · BOUND TO AN OWNER · ON THE RECORD · ',
}: Props) {
  const id = useId().replace(/:/g, '');
  const ticks = Array.from({ length: 72 }, (_, i) => i);
  return (
    <svg
      className={className}
      style={{ width: size, height: size }}
      viewBox="-100 -100 200 200"
      role="presentation"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="0.7"
    >
      {text === '' ? null : (
        <defs>
          <path id={`${id}-ring`} d="M 0 -68 A 68 68 0 1 1 -0.01 -68" />
        </defs>
      )}
      <circle r="96" />
      <circle r="92" />
      <circle r="62" />
      <circle r="50" />
      <circle r="30" />
      {ticks.map((i) => {
        const a = (i / 72) * Math.PI * 2;
        const major = i % 6 === 0;
        const mid = i % 3 === 0;
        const r1 = 92;
        const r2 = major ? 80 : mid ? 85 : 88;
        return (
          <line
            key={i}
            x1={Math.sin(a) * r1}
            y1={-Math.cos(a) * r1}
            x2={Math.sin(a) * r2}
            y2={-Math.cos(a) * r2}
            strokeWidth={major ? 1.1 : 0.6}
          />
        );
      })}
      {text === '' ? null : (
        <text
          fill="currentColor"
          stroke="none"
          style={{ fontFamily: 'var(--face-data)' }}
          fontSize="7.4"
          fontWeight="500"
          letterSpacing="0.6"
        >
          <textPath href={`#${id}-ring`} startOffset="0" textLength="424" lengthAdjust="spacing">
            {text}
          </textPath>
        </text>
      )}
      <path d="M -10 0 H 10 M 0 -10 V 10" />
      <circle r="2.4" fill="currentColor" stroke="none" />
      <circle cx="0" cy="-96" r="3" fill={mark} stroke="none" />
    </svg>
  );
}
