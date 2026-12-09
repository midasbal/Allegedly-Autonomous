'use client';

import { animate, useInView } from 'motion/react';
import { useEffect, useRef } from 'react';

const format = (n: number) => n.toLocaleString('en-US');

/**
 * A number that counts up when it enters the view. The server renders the final value (so it is right without script
 * and under reduced motion); after hydration the number is set to 0 while it is still below the fold, then counts up.
 * The DOM is updated directly, with no React state, so the count costs no re-render. A hidden copy of the final value
 * keeps the width fixed (no layout shift) and gives screen readers the real number.
 */
export function CountUp({ value, className }: { value: number; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const live = useRef<HTMLSpanElement>(null);
  const inView = useInView(box, { once: true, margin: '0px 0px -12% 0px' });
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // before it is seen: show 0 (only when it is not already on screen)
  useEffect(() => {
    if (reduced() || !live.current || !box.current) return;
    const top = box.current.getBoundingClientRect().top;
    if (top > window.innerHeight * 0.88) live.current.textContent = format(0);
  }, []);

  useEffect(() => {
    if (!inView || reduced() || !live.current) return;
    const el = live.current;
    const controls = animate(0, value, {
      duration: 1.7,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: (v) => {
        el.textContent = format(Math.round(v));
      },
      onComplete: () => {
        el.textContent = format(value);
      },
    });
    return () => controls.stop();
  }, [inView, value]);

  return (
    <span ref={box} className={`count${className ? ` ${className}` : ''}`}>
      <span className="count__ghost" aria-hidden="true">
        {format(value)}
      </span>
      <span ref={live} className="count__live" aria-hidden="true">
        {format(value)}
      </span>
      <span className="visually-hidden">{format(value)}</span>
    </span>
  );
}
