'use client';

import Link from 'next/link';
import { useScroll, useMotionValue, useTransform, type MotionValue } from 'motion/react';
import * as m from 'motion/react-m';
import { useRef } from 'react';
import { ENTER_APP_HREF, EXHIBIT_TAGS, type ExhibitTag } from '@/lib/site';
import { REDUCED_MOTION, useMediaQuery } from '@/lib/useMediaQuery';
import { MaskHeading } from './MaskHeading';
import { Reveal } from './Reveal';
import { Rule } from './Rule';

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

type TagProps = {
  tag: ExhibitTag;
  index: number;
  count: number;
  /** progress of the section through the viewport, 0 to 1 (a constant 0.5 when nothing is scroll-driven) */
  progress: MotionValue<number>;
  draggable: boolean;
};

/**
 * One exhibit tag. The outer element is placed by scroll: it drifts in from beyond the edge of the ring while the
 * section approaches (progress 0.04 to 0.46), then the ring turns slowly as scrolling goes on, and each tag has its own
 * depth, so they shift a little against each other. The inner element carries the drag, so the two never fight.
 */
function RingTag({ tag, index, count, progress, draggable }: TagProps) {
  const base = (index / count) * TAU - Math.PI / 2 + Math.PI / count;
  const depth = 0.6 + (((index * 5) % 7) / 7) * 0.8;
  const tilt = ((index * 37) % 9) - 4;

  const settle = () => easeOut(clamp01((progress.get() - 0.04) / 0.42));
  const angle = (s: number) => base + (progress.get() - 0.5) * 1.1 + (1 - s) * (index % 2 ? 0.6 : -0.6);
  const spread = (s: number) => 1 + (1 - s) * 1.5;

  const left = useTransform(() => {
    const s = settle();
    return `${50 + 46 * Math.cos(angle(s)) * spread(s)}%`;
  });
  const top = useTransform(() => {
    const s = settle();
    return `${50 + 43 * Math.sin(angle(s)) * spread(s)}%`;
  });
  const opacity = useTransform(() => settle());
  const y = useTransform(() => (0.5 - progress.get()) * 70 * (depth - 1));

  return (
    <m.span className="enter__slot" style={{ left, top, opacity, y }}>
      <m.span
        className="enter__tag mono"
        style={{ rotate: tilt }}
        drag={draggable}
        dragSnapToOrigin
        dragElastic={0.4}
        dragMomentum={false}
        dragTransition={{ bounceStiffness: 260, bounceDamping: 16 }}
        whileDrag={{ scale: 1.07, rotate: 0 }}
      >
        EXHIBIT {tag.n} {tag.label}
      </m.span>
    </m.span>
  );
}

/**
 * The closing call to action. A ring of exhibit tags sits around it. On a wide screen without reduced motion the ring is
 * driven by scroll (tags arrive from the edges, the ring turns, an orbit line draws itself, the copy drifts against the
 * tags) and the tags can be dragged; they spring back. On a small screen, or with reduced motion, the tags are simply
 * in place (a static row on small screens).
 */
export function EnterApp() {
  const wide = useMediaQuery('(min-width: 720px)');
  const reduced = useMediaQuery(REDUCED_MOTION);
  // the section is remounted when the mode changes, so every scroll-driven value is built once for one mode
  return <EnterSection key={`${wide}-${reduced}`} wide={wide} animated={wide && !reduced} />;
}

function EnterSection({ wide, animated }: { wide: boolean; animated: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start end', 'end start'] });
  const still = useMotionValue(0.5);
  const progress = animated ? scrollYProgress : still;

  const orbit = useTransform(progress, (p) => easeOut(clamp01((p - 0.05) / 0.45)));
  const copyY = useTransform(progress, (p) => (animated ? (0.5 - p) * 90 : 0));

  return (
    <section ref={ref} id="enter" className="section enter" aria-labelledby="enter-title">
      <Rule className="section__rule" />
      <div className="wrap enter__stage">
        <svg className="enter__orbit" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <m.ellipse cx="50" cy="50" rx="46" ry="43" style={{ pathLength: orbit }} />
        </svg>

        <div className="enter__ring" aria-hidden="true">
          {EXHIBIT_TAGS.map((tag, i) => (
            <RingTag
              key={tag.n}
              tag={tag}
              index={i}
              count={EXHIBIT_TAGS.length}
              progress={progress}
              draggable={wide}
            />
          ))}
        </div>

        <m.div className="enter__copy" style={{ y: copyY }}>
          <MaskHeading
            id="enter-title"
            className="enter__title display"
            lines={[
              'Check who',
              <span key="a" className="hedge">
                answers.
              </span>,
            ]}
          />
          <Reveal delay={0.35}>
            <p className="enter__line">Bind a key, resolve a payment, replay a receipt.</p>
          </Reveal>
          <Reveal delay={0.45}>
            <Link href={ENTER_APP_HREF} className="btn btn--accent enter__btn">
              Enter app{' '}
              <span className="btn__arrow" aria-hidden="true">
                &rarr;
              </span>
            </Link>
          </Reveal>
        </m.div>
      </div>
    </section>
  );
}
