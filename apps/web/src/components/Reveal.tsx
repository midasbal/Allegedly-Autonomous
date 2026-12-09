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
 * A quiet reveal on entering the viewport: a short rise and a blur that sharpens. It runs once. Without script, and for
 * people who ask for reduced motion, a rule in base.css and a <noscript> style in the layout show the block as it is.
 */
export function Reveal({ children, className, delay = 0, rise = 22 }: Props) {
  return (
    <m.div
      className={`reveal${className ? ` ${className}` : ''}`}
      initial={{ opacity: 0, y: rise, filter: 'blur(8px)' }}
      whileInView={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      viewport={{ once: true, margin: '0px 0px -12% 0px' }}
      transition={{ duration: 0.9, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </m.div>
  );
}
