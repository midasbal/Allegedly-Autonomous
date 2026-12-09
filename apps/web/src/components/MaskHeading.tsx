'use client';

import { useInView } from 'motion/react';
import * as m from 'motion/react-m';
import { useRef, type ReactNode } from 'react';

type Props = {
  as?: 'h1' | 'h2' | 'h3';
  id?: string;
  className?: string;
  /** one entry per visual line; each rises out of its own mask, one after the other */
  lines: readonly ReactNode[];
  /** seconds before the first line */
  delay?: number;
  /** seconds each line takes to rise (the landing's own value by default; the app's stage uses a shorter one) */
  duration?: number;
};

/**
 * A heading revealed through a mask: each line slides up from behind a clip, staggered. It is not a fade, and nothing
 * bounces. The heading itself is observed (an element hidden behind its own clip is never "in view"), and the lines
 * follow. Without script, and with reduced motion, the lines are simply there (see base.css and the layout).
 */
export function MaskHeading({ as: Tag = 'h2', id, className, lines, delay = 0, duration = 1.05 }: Props) {
  const ref = useRef<HTMLHeadingElement>(null);
  const inView = useInView(ref, { once: true, margin: '0px 0px -10% 0px' });

  return (
    <Tag ref={ref} id={id} className={className}>
      {lines.map((line, i) => (
        <span className="mask__line" key={i}>
          <m.span
            className="mask__inner"
            initial={{ y: '112%' }}
            animate={{ y: inView ? '0%' : '112%' }}
            transition={{ duration, delay: delay + i * 0.13, ease: [0.22, 1, 0.36, 1] }}
          >
            {line}
          </m.span>
        </span>
      ))}
    </Tag>
  );
}
