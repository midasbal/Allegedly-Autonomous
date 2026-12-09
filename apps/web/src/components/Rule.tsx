'use client';

import * as m from 'motion/react-m';

/** A hairline that draws itself from the left when it enters the view. Runs once. */
export function Rule({ className, delay = 0 }: { className?: string; delay?: number }) {
  return (
    <m.span
      aria-hidden="true"
      className={`rule-draw${className ? ` ${className}` : ''}`}
      initial={{ scaleX: 0 }}
      whileInView={{ scaleX: 1 }}
      viewport={{ once: true, margin: '0px 0px -6% 0px' }}
      transition={{ duration: 1.2, delay, ease: [0.65, 0, 0.35, 1] }}
    />
  );
}
