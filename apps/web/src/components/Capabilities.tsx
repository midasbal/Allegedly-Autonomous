'use client';

import * as m from 'motion/react-m';
import { useState } from 'react';
import { CAPABILITIES } from '@/lib/site';
import { Eyebrow } from './Eyebrow';
import { MaskHeading } from './MaskHeading';
import { Rule } from './Rule';

// each card sits at its own small angle until the cursor is over the grid, then snaps into the grid
const SCATTER: readonly { r: number; x: number; y: number }[] = [
  { r: -2.4, x: 4, y: 6 },
  { r: 1.8, x: 0, y: -4 },
  { r: -1.4, x: -2, y: 8 },
  { r: 2.6, x: -4, y: -6 },
  { r: 1.6, x: 6, y: 4 },
  { r: -2.8, x: 2, y: 8 },
  { r: 1.2, x: -2, y: -4 },
  { r: -2, x: -6, y: 4 },
];

/*
 * Pointer devices: scattered until the cursor is over the grid, then a clean grid. Touch screens have no hover and
 * reduced motion asks for none, so there the cards start in the grid (see sections.css). Each card arrives with a
 * staggered rise; the scatter is on an inner element so the two transforms never fight.
 */
export function Capabilities() {
  const [tidy, setTidy] = useState(false);

  return (
    <section id="capabilities" className="section caps" aria-labelledby="caps-title">
      <Rule className="section__rule" />
      <div className="wrap">
        <Eyebrow tag="Exhibit C" label="Capabilities" />
        <MaskHeading
          id="caps-title"
          className="caps__title display"
          lines={[
            'Eight things it does,',
            <>
              each one <span className="hedge">on the record</span>.
            </>,
          ]}
        />

        <ul
          className="caps__grid"
          data-tidy={tidy}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse' || event.pointerType === 'pen') setTidy(true);
          }}
          onPointerLeave={() => setTidy(false)}
        >
          {CAPABILITIES.map((cap, i) => {
            const s = SCATTER[i % SCATTER.length];
            return (
              <m.li
                key={cap.title}
                className="caps__slot"
                initial={{ opacity: 0, y: 36 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: '0px 0px -8% 0px' }}
                transition={{ duration: 0.9, delay: (i % 4) * 0.09, ease: [0.22, 1, 0.36, 1] }}
              >
                <div
                  className="caps__card"
                  style={{
                    ['--r' as string]: `${s?.r ?? 0}deg`,
                    ['--x' as string]: `${s?.x ?? 0}px`,
                    ['--y' as string]: `${s?.y ?? 0}px`,
                  }}
                >
                  <p className="caps__n mono" aria-hidden="true">
                    {String(i + 1).padStart(2, '0')}
                  </p>
                  <h3 className="caps__card-title display">{cap.title}</h3>
                  <p className="caps__body">{cap.body}</p>
                  <p className="caps__tag mono">{cap.tag}</p>
                </div>
              </m.li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
