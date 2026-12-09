'use client';

import { LazyMotion, MotionConfig } from 'motion/react';
import type { ReactNode } from 'react';

// Motion's features are fetched after hydration, so the first paint carries no animation code. Components use `m.*`,
// never `motion.*`, and `strict` makes a mistake loud. reducedMotion="user" follows prefers-reduced-motion.
const loadFeatures = () => import('./motion-features').then((module) => module.default);

export function MotionProvider({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={loadFeatures} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}
