'use client';

import * as m from 'motion/react-m';
import type { ReactNode } from 'react';

type Props = {
  children: ReactNode;
  className?: string;
  /** seconds */
  delay?: number;
  /** pixels the block travels while it arrives */
  rise?: number;
};

/**
 * A quiet reveal on entering the viewport: a short rise and a fade, eased out, no overshoot. It runs once. Without
 * script, and for people who ask for reduced motion, a rule in base.css and a <noscript> style in the layout show the
 * block as it is. (Headings use MaskHeading, hairlines use Rule, numbers use CountUp.)
 */
export function Reveal({ children, className, delay = 0, rise = 26 }: Props) {
  return (
    <m.div
      className={`reveal${className ? ` ${className}` : ''}`}
      initial={{ opacity: 0, y: rise }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '0px 0px -10% 0px' }}
      transition={{ duration: 0.95, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </m.div>
  );
}
