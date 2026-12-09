import type { Metadata } from 'next';
import { Eyebrow } from '@/components/Eyebrow';
import { Wordmark } from '@/components/Wordmark';
import {
  altDotA,
  altDotB,
  altGroteskA,
  altGroteskB,
  altMonoA,
  altMonoB,
  altSerifA,
  altSerifB,
} from './alternatives';

// A working page for choosing the palette, the faces and the wordmark. Not part of the final site.
export const metadata: Metadata = {
  title: 'Brand',
  robots: { index: false, follow: false },
};

type Swatch = { token: string; hex: string; role: string; contrast: string; text: string };

// contrast ratios are WCAG 2.x, computed from the hex values (see styles/tokens.css)
const SWATCHES: readonly Swatch[] = [
  { token: '--ink', hex: '#0D0D0B', role: 'Background', contrast: 'paper on ink 15.78', text: '#ECE7DC' },
  { token: '--paper', hex: '#ECE7DC', role: 'Primary text', contrast: 'on ink 15.78', text: '#0D0D0B' },
  {
    token: '--graphite',
    hex: '#8C877C',
    role: 'Secondary text, on ink or panel',
    contrast: 'on ink 5.44, on panel 5.07',
    text: '#0D0D0B',
  },
  {
    token: '--graphite-soft',
    hex: '#B0AB9F',
    role: 'Secondary text on a line surface',
    contrast: 'on ink 8.50, on line 6.36',
    text: '#0D0D0B',
  },
  {
    token: '--line',
    hex: '#2A2925',
    role: 'Hairlines, small surfaces',
    contrast: 'graphite on line 4.07 (too low for text)',
    text: '#ECE7DC',
  },
  {
    token: '--panel',
    hex: '#161614',
    role: 'Large quiet surface',
    contrast: 'paper on panel 14.69',
    text: '#ECE7DC',
  },
  {
    token: '--stamp',
    hex: '#E0482F',
    role: 'The only accent: logo, active, refused',
    contrast: 'on ink 4.76, ink on stamp 4.76',
    text: '#0D0D0B',
  },
  {
    token: '--verdict',
    hex: '#8FB98B',
    role: 'Accountable verdicts only',
    contrast: 'on ink 8.78',
    text: '#0D0D0B',
  },
];

type Option = { name: string; className: string; note: string; current?: boolean };

const ROLES: readonly {
  role: string;
  sample: 'headline' | 'hedge' | 'data' | 'dot';
  options: readonly Option[];
}[] = [
  {
    role: 'Headlines',
    sample: 'headline',
    options: [
      {
        name: 'Schibsted Grotesk',
        className: 'face-current-grotesk',
        note: 'Chosen in the brief. Sturdy, editorial, tight at heavy weights.',
        current: true,
      },
      {
        name: 'Bricolage Grotesque',
        className: 'face-alt-grotesk-a',
        note: 'More character in the joins. Warmer, less neutral.',
      },
      {
        name: 'Space Grotesk',
        className: 'face-alt-grotesk-b',
        note: 'Geometric and technical. Widely seen.',
      },
    ],
  },
  {
    role: 'The hedged word',
    sample: 'hedge',
    options: [
      {
        name: 'Instrument Serif Italic',
        className: 'face-current-serif',
        note: 'Chosen in the brief. Condensed, high contrast, one weight.',
        current: true,
      },
      {
        name: 'Fraunces Italic',
        className: 'face-alt-serif-a',
        note: 'Soft, wonky, variable. Friendlier than the brief.',
      },
      {
        name: 'Newsreader Italic',
        className: 'face-alt-serif-b',
        note: 'A newspaper face. Quieter, closest to the word allegedly in print.',
      },
    ],
  },
  {
    role: 'Data, hashes, labels',
    sample: 'data',
    options: [
      {
        name: 'IBM Plex Mono',
        className: 'face-current-mono',
        note: 'Chosen in the brief. Slab details, clear 0 and O, 1 and l.',
        current: true,
      },
      {
        name: 'JetBrains Mono',
        className: 'face-alt-mono-a',
        note: 'Taller x-height, very legible at 12px.',
      },
      {
        name: 'Martian Mono',
        className: 'face-alt-mono-b',
        note: 'Wide and distinctive. Takes more room per hash.',
      },
    ],
  },
  {
    role: 'Exhibit numerals',
    sample: 'dot',
    options: [
      {
        name: 'Doto',
        className: 'face-current-dot',
        note: 'Chosen in the brief. A true dot matrix with a weight axis.',
        current: true,
      },
      {
        name: 'Silkscreen',
        className: 'face-alt-dot-a',
        note: 'Pixel capitals. Crisper, more game than machine.',
      },
      {
        name: 'Tiny5',
        className: 'face-alt-dot-b',
        note: 'Small pixel face. Reads well even at modest sizes.',
      },
    ],
  },
];

const SAMPLES = {
  headline: 'Autonomous, allegedly.',
  hedge: 'allegedly',
  data: '6bf248b1301f347d79e4f56bdb061864bf6da67687d76f6d969f0fc4b37de0a5',
  dot: '01 02 03 04 05',
} as const;

const altVars = [altGroteskA, altGroteskB, altSerifA, altSerifB, altMonoA, altMonoB, altDotA, altDotB]
  .map((face) => face.variable)
  .join(' ');

export default function BrandPage() {
  return (
    <div className={`brand ${altVars}`}>
      <section className="section brand__intro">
        <div className="wrap">
          <Eyebrow tag="Working page" label="/brand" />
          <h1 className="display brand__title">Palette, type and wordmark.</h1>
          <p className="lede">
            A page for choosing on screen. Every colour, face and size on the site comes from a token in
            styles/tokens.css, so a choice made here changes in one place. This route is not part of the final
            site.
          </p>
        </div>
      </section>

      <section className="section" aria-labelledby="brand-palette">
        <div className="wrap">
          <Eyebrow tag="01" label="Palette" />
          <h2 id="brand-palette" className="brand__h2 display">
            Palette
          </h2>
          <ul className="brand__swatches">
            {SWATCHES.map((s) => (
              <li key={s.token} className="brand__swatch" style={{ background: s.hex, color: s.text }}>
                <p className="mono brand__token">{s.token}</p>
                <p className="brand__hex mono">{s.hex}</p>
                <p className="brand__role">{s.role}</p>
                <p className="brand__contrast mono">{s.contrast}</p>
              </li>
            ))}
          </ul>
          <p className="brand__aside mono">
            Findings: graphite on the line colour is 4.07, below the 4.5 needed for small text, so a lighter
            graphite is added for that case. Stamp red text passes on ink only (4.76) and fails on the panel
            (4.43), so red is used for marks, borders and large type there. A red button takes an ink label
            (4.76), not a paper one (3.31).
          </p>
        </div>
      </section>

      <section className="section" aria-labelledby="brand-type">
        <div className="wrap">
          <Eyebrow tag="02" label="Type" />
          <h2 id="brand-type" className="brand__h2 display">
            Type, three options per role
          </h2>
          <div className="brand__roles">
            {ROLES.map((role) => (
              <div key={role.role} className="brand__role-block">
                <h3 className="mono brand__role-name">{role.role}</h3>
                <ul className="brand__options">
                  {role.options.map((option) => (
                    <li key={option.name} className="brand__option">
                      <p className="brand__option-name mono">
                        {option.name}
                        {option.current ? <span className="brand__current">in use</span> : null}
                      </p>
                      <p className={`brand__sample brand__sample--${role.sample} ${option.className}`}>
                        {SAMPLES[role.sample]}
                      </p>
                      <p className="brand__option-note">{option.note}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="brand-wordmark">
        <div className="wrap">
          <Eyebrow tag="03" label="Wordmark" />
          <h2 id="brand-wordmark" className="brand__h2 display">
            Wordmark, three variants
          </h2>
          <ul className="brand__marks">
            {([1, 2, 3] as const).map((variant) => (
              <li key={variant} className="brand__mark">
                <p className="mono brand__option-name">
                  Variant {variant}
                  {variant === 1 ? <span className="brand__current">default</span> : null}
                </p>
                <div className="brand__mark-large">
                  <Wordmark variant={variant} size="1.9rem" />
                </div>
                <div className="brand__mark-small">
                  <Wordmark variant={variant} />
                  <span className="mono brand__option-note">header size</span>
                </div>
                <div className="brand__mark-small brand__mark-panel">
                  <Wordmark variant={variant} size="0.85rem" />
                  <span className="mono brand__option-note">footer size</span>
                </div>
              </li>
            ))}
          </ul>
          <p className="brand__aside mono">
            1: serif italic and heavy caps, two voices. 2: one voice, one red strike. 3: one red letter; at
            small sizes it reads like a rendering fault.
          </p>
        </div>
      </section>
    </div>
  );
}
