'use client';

import { useState } from 'react';
import { CAPABILITIES } from '@/lib/site';
import { Eyebrow } from './Eyebrow';
import { Reveal } from './Reveal';

// each card sits at its own small angle and offset until the cursor is over the section, then snaps into the grid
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
 * Pointer devices: scattered until the cursor is over the grid, then a clean grid. A button does the same for keyboard
 * users. Touch screens have no hover and reduced motion asks for none, so there the cards start in the grid
 * (see caps.css).
 */
export function Capabilities() {
  const [hover, setHover] = useState(false);
  const [held, setHeld] = useState(false);
  const tidy = hover || held;

  return (
    <section id="capabilities" className="section caps" aria-labelledby="caps-title">
      <div className="wrap">
        <Eyebrow tag="Exhibit C" label="Capabilities" />
        <div className="caps__head">
          <Reveal>
            <h2 id="caps-title" className="caps__title display">
              Eight things it does, each one <span className="hedge">on the record</span>.
            </h2>
          </Reveal>
          <button
            type="button"
            className="caps__toggle mono"
            aria-pressed={held}
            onClick={() => setHeld((value) => !value)}
          >
            {held ? 'Scatter the cards' : 'Straighten the cards'}
          </button>
        </div>

        <ul
          className="caps__grid"
          data-tidy={tidy}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse' || event.pointerType === 'pen') setHover(true);
          }}
          onPointerLeave={() => setHover(false)}
        >
          {CAPABILITIES.map((cap, i) => {
            const s = SCATTER[i % SCATTER.length];
            return (
              <li
                key={cap.title}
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
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
