import type { Metadata } from 'next';
import { AccentSwitcher } from '@/components/AccentSwitcher';
import { Eyebrow } from '@/components/Eyebrow';
import { ReceiptCard } from '@/components/ReceiptCard';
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

// A working page for choosing the accent, the faces and the wordmark. Not part of the final site.
export const metadata: Metadata = {
  title: 'Brand',
  robots: { index: false, follow: false },
};

type Swatch = { token: string; hex: string; role: string; contrast: string; text: string };

// contrast ratios are WCAG 2.x, computed from the hex values (apps/web/test/tokens.test.ts recomputes them)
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
    contrast: 'not for text (graphite on it 4.07)',
    text: '#ECE7DC',
  },
  {
    token: '--panel',
    hex: '#161614',
    role: 'Large quiet surface',
    contrast: 'paper on panel 14.69',
    text: '#ECE7DC',
  },
];

type AccentRow = {
  name: string;
  fill: string;
  label: string;
  labelColour: string;
  onFill: string;
  text: string;
  onInk: string;
  onPanel: string;
  note: string;
};

const ACCENT_ROWS: readonly AccentRow[] = [
  {
    name: 'yellow',
    fill: '#E8B931',
    label: 'ink',
    labelColour: '#0D0D0B',
    onFill: '10.57',
    text: '#E8B931',
    onInk: '10.57',
    onPanel: '9.85',
    note: 'Default. The evidence-tag yellow.',
  },
  {
    name: 'ochre',
    fill: '#C99A2E',
    label: 'ink',
    labelColour: '#0D0D0B',
    onFill: '7.55',
    text: '#C99A2E',
    onInk: '7.55',
    onPanel: '7.03',
    note: 'Quieter, more brass than tag.',
  },
  {
    name: 'ultramarine',
    fill: '#3B5BDB',
    label: 'paper',
    labelColour: '#ECE7DC',
    onFill: '4.60',
    text: '#8BA0F5',
    onInk: '7.82',
    onPanel: '7.29',
    note: 'Ink on it would be 3.43, so it takes paper. As text on dark it needs the lighter #8BA0F5.',
  },
  {
    name: 'verdigris',
    fill: '#4FA3A0',
    label: 'ink',
    labelColour: '#0D0D0B',
    onFill: '6.56',
    text: '#4FA3A0',
    onInk: '6.56',
    onPanel: '6.11',
    note: 'The nearest to the verdict green (60 degrees of hue apart).',
  },
];

type Option = { name: string; className: string; note: string; current?: boolean };

const ROLES: readonly { role: string; sample: 'headline' | 'hedge' | 'dot'; options: readonly Option[] }[] = [
  {
    role: 'Headlines',
    sample: 'headline',
    options: [
      {
        name: 'Schibsted Grotesk',
        className: 'face-current-grotesk',
        note: 'Kept. Sturdy, editorial, tight at heavy weights.',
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
        note: 'Kept. Condensed, high contrast, one weight.',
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
    role: 'Exhibit numerals',
    sample: 'dot',
    options: [
      {
        name: 'Doto',
        className: 'face-current-dot',
        note: 'Kept. A true dot matrix with a weight axis.',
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
  dot: '01 02 03 04 05',
} as const;

// the data face, compared in use: the same receipt card and the same label row set in each
const MONO_OPTIONS: readonly { name: string; face: string; note: string; current?: boolean }[] = [
  {
    name: 'IBM Plex Mono',
    face: 'var(--font-mono), ui-monospace, monospace',
    note: 'Default. Slab details, clear 0 and O, 1 and l.',
    current: true,
  },
  {
    name: 'JetBrains Mono',
    face: 'var(--alt-mono-a), ui-monospace, monospace',
    note: 'Taller x-height, very legible small.',
  },
  {
    name: 'Martian Mono',
    face: 'var(--alt-mono-b), ui-monospace, monospace',
    note: 'Wide and distinctive. Takes more room per hash.',
  },
];

const altVars = [altGroteskA, altGroteskB, altSerifA, altSerifB, altMonoA, altMonoB, altDotA, altDotB]
  .map((face) => face.variable)
  .join(' ');

export default function BrandPage() {
  return (
    <div className={`brand ${altVars}`}>
      <section className="section brand__intro">
        <div className="wrap">
          <Eyebrow tag="Working page" label="/brand" />
          <h1 className="display brand__title">Accent, type and wordmark.</h1>
          <p className="lede">
            A page for choosing on screen. Every colour, face and size on the site comes from a token in
            styles/tokens.css, so a choice made here changes in one place. This route is not part of the final
            site.
          </p>
        </div>
      </section>

      <section className="section" aria-labelledby="brand-accent">
        <div className="wrap">
          <Eyebrow tag="01" label="Accent" />
          <h2 id="brand-accent" className="brand__h2 display">
            Accent, four candidates
          </h2>
          <p className="brand__aside mono">
            Switch here and the whole site changes, on every page and for this tab. Or add ?accent=yellow,
            ochre, ultramarine or verdigris to any address.
          </p>
          <AccentSwitcher />

          <div className="brand__live">
            <p className="brand__live-label mono">In use now</p>
            <div className="brand__live-row">
              <a className="btn btn--accent" href="#brand-accent">
                Enter app
              </a>
              <span className="brand__live-text mono">accent as text</span>
              <span className="brand__live-chip mono" style={{ borderColor: 'var(--accent)' }}>
                tag
              </span>
              <span
                className="brand__sem mono"
                style={{ color: 'var(--verdict)', borderColor: 'var(--verdict)' }}
              >
                ACCOUNTABLE
              </span>
              <span
                className="brand__sem mono"
                style={{ color: 'var(--refused)', borderColor: 'var(--refused)' }}
              >
                REFUSED
              </span>
            </div>
          </div>

          <div className="brand__table-wrap">
            <table className="brand__table mono">
              <caption className="visually-hidden">Contrast of each accent candidate</caption>
              <thead>
                <tr>
                  <th scope="col">Accent</th>
                  <th scope="col">Fill</th>
                  <th scope="col">Label on the fill</th>
                  <th scope="col">As text, on ink</th>
                  <th scope="col">As text, on panel</th>
                </tr>
              </thead>
              <tbody>
                {ACCENT_ROWS.map((row) => (
                  <tr key={row.name}>
                    <th scope="row">
                      {row.name}
                      <span className="brand__table-note">{row.note}</span>
                    </th>
                    <td>
                      <span className="brand__fill" style={{ background: row.fill, color: row.labelColour }}>
                        {row.fill}
                      </span>
                    </td>
                    <td>
                      {row.label} ({row.onFill})
                    </td>
                    <td style={{ color: row.text }}>
                      {row.text} ({row.onInk})
                    </td>
                    <td style={{ color: row.text }}>{row.onPanel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="brand__semantics">
            <li className="brand__sem-card">
              <p
                className="brand__sem mono"
                style={{ color: 'var(--verdict)', borderColor: 'var(--verdict)' }}
              >
                ACCOUNTABLE
              </p>
              <p className="mono">#8FB98B</p>
              <p className="brand__option-note">
                Only for an accountable verdict. 8.78 on ink, 8.18 on panel.
              </p>
            </li>
            <li className="brand__sem-card">
              <p
                className="brand__sem mono"
                style={{ color: 'var(--refused)', borderColor: 'var(--refused)' }}
              >
                REFUSED
              </p>
              <p className="mono">#D0675A</p>
              <p className="brand__option-note">
                Only for a refusal: a revoked agent, a refused payment. 5.34 on ink, 4.98 on panel. Never
                decoration.
              </p>
            </li>
            <li className="brand__sem-card">
              <p
                className="brand__sem mono"
                style={{ color: 'var(--accent-text)', borderColor: 'var(--accent)' }}
              >
                ACCENT
              </p>
              <p className="mono">per accent</p>
              <p className="brand__option-note">
                Marks, buttons, the footer block. Never a verdict. It changes; the two above do not.
              </p>
            </li>
          </ul>
        </div>
      </section>

      <section className="section" aria-labelledby="brand-palette">
        <div className="wrap">
          <Eyebrow tag="02" label="Palette" />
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
            <li className="brand__swatch" style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}>
              <p className="mono brand__token">--accent</p>
              <p className="brand__hex mono">the one chosen above</p>
              <p className="brand__role">Fills, marks, the footer</p>
              <p className="brand__contrast mono">label: --on-accent</p>
            </li>
            <li className="brand__swatch" style={{ background: 'var(--verdict)', color: '#0D0D0B' }}>
              <p className="mono brand__token">--verdict</p>
              <p className="brand__hex mono">#8FB98B</p>
              <p className="brand__role">Accountable verdicts only</p>
              <p className="brand__contrast mono">on ink 8.78</p>
            </li>
            <li className="brand__swatch" style={{ background: 'var(--refused)', color: '#0D0D0B' }}>
              <p className="mono brand__token">--refused</p>
              <p className="brand__hex mono">#D0675A</p>
              <p className="brand__role">Refusals only</p>
              <p className="brand__contrast mono">on ink 5.34</p>
            </li>
          </ul>
        </div>
      </section>

      <section className="section" aria-labelledby="brand-type">
        <div className="wrap">
          <Eyebrow tag="03" label="Type" />
          <h2 id="brand-type" className="brand__h2 display">
            Type
          </h2>
          <p className="brand__aside mono">
            Schibsted Grotesk, Instrument Serif and Doto are kept. The two alternatives per role are still
            here to compare. The data face is compared below in use.
          </p>
          <div className="brand__roles">
            {ROLES.map((role) => (
              <div key={role.role} className="brand__role-block">
                <h3 className="mono brand__role-name">{role.role}</h3>
                <ul className="brand__options">
                  {role.options.map((option) => (
                    <li key={option.name} className="brand__option">
                      <p className="brand__option-name mono">
                        {option.name}
                        {option.current ? <span className="brand__current">kept</span> : null}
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

      <section className="section" aria-labelledby="brand-mono">
        <div className="wrap">
          <Eyebrow tag="04" label="Data face, in use" />
          <h2 id="brand-mono" className="brand__h2 display">
            Data face, three options in use
          </h2>
          <p className="brand__aside mono">
            The same receipt card and the same label row, set in each. IBM Plex Mono stays the default.
          </p>
          <ul className="brand__monos">
            {MONO_OPTIONS.map((option) => (
              <li
                key={option.name}
                className="brand__mono-col"
                style={{ ['--face-data' as string]: option.face }}
              >
                <p className="brand__option-name mono">
                  {option.name}
                  {option.current ? <span className="brand__current">default</span> : null}
                </p>
                <p className="brand__option-note">{option.note}</p>
                <div className="brand__labels">
                  <span className="eyebrow__tag mono">EXHIBIT D</span>
                  <span className="brand__label mono">RECEIPT / D-1</span>
                  <span className="brand__label mono">0x999c&hellip;eDC0</span>
                  <span className="brand__label mono">ccd:testnet</span>
                  <span className="brand__label mono">51,592,523</span>
                </div>
                <ReceiptCard />
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="section" aria-labelledby="brand-wordmark">
        <div className="wrap">
          <Eyebrow tag="05" label="Wordmark" />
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
            1: serif italic and heavy caps, two voices. 2: one voice, one accent strike. 3: one accent letter;
            at small sizes it reads like a rendering fault.
          </p>
        </div>
      </section>
    </div>
  );
}
