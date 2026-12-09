'use client';

import Link from 'next/link';
import * as m from 'motion/react-m';
import { ENTER_APP_HREF, EXHIBIT_TAGS } from '@/lib/site';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { Reveal } from './Reveal';

// positions on an ellipse around the call to action, in percent of the box; the offset keeps tags off the top and bottom
const RING = EXHIBIT_TAGS.map((tag, i) => {
  const angle = (i / EXHIBIT_TAGS.length) * Math.PI * 2 - Math.PI / 2 + Math.PI / EXHIBIT_TAGS.length;
  return {
    ...tag,
    left: `${(50 + 46 * Math.cos(angle)).toFixed(2)}%`,
    top: `${(50 + 43 * Math.sin(angle)).toFixed(2)}%`,
    tilt: ((i * 37) % 9) - 4,
  };
});

/**
 * The closing call to action. A ring of exhibit tags sits around it. On a wide screen the tags can be dragged and
 * spring back to their place; on a small screen they are a static row above the headline.
 */
export function EnterApp() {
  const draggable = useMediaQuery('(min-width: 720px)');

  return (
    <section id="enter" className="section enter" aria-labelledby="enter-title">
      <div className="wrap enter__stage">
        <div className="enter__ring" aria-hidden="true">
          {RING.map((tag) => (
            <m.span
              key={tag.n}
              className="enter__tag mono"
              style={{ ['--left' as string]: tag.left, ['--top' as string]: tag.top, rotate: tag.tilt }}
              drag={draggable}
              dragSnapToOrigin
              dragElastic={0.4}
              dragMomentum={false}
              dragTransition={{ bounceStiffness: 260, bounceDamping: 16 }}
              whileDrag={{ scale: 1.07, rotate: 0, cursor: 'grabbing' }}
            >
              EXHIBIT {tag.n} {tag.label}
            </m.span>
          ))}
        </div>

        <div className="enter__copy">
          <Reveal>
            <h2 id="enter-title" className="enter__title display">
              Check who <span className="hedge">answers</span>.
            </h2>
          </Reveal>
          <Reveal delay={0.1}>
            <p className="enter__line">Bind a key, resolve a payment, replay a receipt.</p>
          </Reveal>
          <Reveal delay={0.2}>
            <Link href={ENTER_APP_HREF} className="btn btn--stamp enter__btn">
              Enter app{' '}
              <span className="btn__arrow" aria-hidden="true">
                &rarr;
              </span>
            </Link>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
