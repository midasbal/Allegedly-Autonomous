'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { STEPS } from '@/lib/site';
import { Eyebrow } from '../Eyebrow';
import { HowDiagram, WHOLE, zoomFor, zoomTransform } from './HowDiagram';

/*
 * Two layouts, both in the page, switched by CSS (so nothing moves when the script arrives):
 *  - pinned (desktop, no reduced motion): the section is pinned by GSAP ScrollTrigger; the left column changes by step
 *    and the diagram on the right zooms into the part the step is about.
 *  - stacked (small screens, or reduced motion): five steps one under the other, each with the whole diagram and the
 *    step's part highlighted. No pinning, no zoom.
 * GSAP is loaded on demand and only when the pinned layout is on.
 */

const PIN_QUERY = '(min-width: 1024px) and (prefers-reduced-motion: no-preference)';

export function HowItWorks() {
  const uid = useId().replace(/:/g, '');
  const sectionRef = useRef<HTMLElement>(null);
  const pinRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<SVGGElement>(null);
  const triggerRef = useRef<{ start: number; end: number } | null>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const section = sectionRef.current;
    const pin = pinRef.current;
    if (!section || !pin) return;

    let disposed = false;
    let cleanup: (() => void) | undefined;

    void (async () => {
      const [{ gsap }, { ScrollTrigger }] = await Promise.all([import('gsap'), import('gsap/ScrollTrigger')]);
      if (disposed) return;
      gsap.registerPlugin(ScrollTrigger);

      const media = gsap.matchMedia();
      media.add(PIN_QUERY, () => {
        const view = { ...zoomFor(0) };
        const apply = () => groupRef.current?.setAttribute('transform', zoomTransform(view));
        let current = 0;
        apply();

        const trigger = ScrollTrigger.create({
          trigger: pin,
          start: 'top top',
          end: () => `+=${Math.round(window.innerHeight * STEPS.length * 0.8)}`,
          pin: true,
          anticipatePin: 1,
          invalidateOnRefresh: true,
          onRefresh: (self) => {
            triggerRef.current = { start: self.start, end: self.end };
          },
          onUpdate: (self) => {
            const next = Math.min(STEPS.length - 1, Math.floor(self.progress * STEPS.length));
            if (next === current) return;
            current = next;
            setActive(next);
            gsap.to(view, {
              ...zoomFor(next),
              duration: 1.1,
              ease: 'power3.inOut',
              overwrite: true,
              onUpdate: apply,
            });
          },
        });
        triggerRef.current = { start: trigger.start, end: trigger.end };

        return () => {
          gsap.killTweensOf(view);
          trigger.kill();
          triggerRef.current = null;
          groupRef.current?.setAttribute('transform', zoomTransform(WHOLE));
          current = 0;
          setActive(0);
        };
      });

      cleanup = () => media.revert();
    })();

    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  const goTo = (index: number) => {
    const range = triggerRef.current;
    if (!range) return;
    const top = range.start + ((index + 0.5) / STEPS.length) * (range.end - range.start);
    window.scrollTo({ top, behavior: 'smooth' });
  };

  const current = STEPS[active] ?? STEPS[0];

  return (
    <section id="how" ref={sectionRef} className="section how" aria-labelledby="how-title">
      {/* pinned layout */}
      <div ref={pinRef} className="how__pin">
        <div className="wrap how__grid">
          <div className="how__left">
            <Eyebrow tag="Exhibit B" label="How it works" />
            <h2 id="how-title" className="visually-hidden">
              How it works, in five steps
            </h2>

            <div className="how__steps">
              {STEPS.map((step, i) => (
                <article key={step.n} className="how__step" data-active={i === active}>
                  <p className="how__numeral" aria-hidden="true">
                    {step.n}
                  </p>
                  <h3 className="how__title display">
                    <span className="visually-hidden">Step {step.n}: </span>
                    {step.title}
                  </h3>
                  <p className="how__body mono">{step.body}</p>
                </article>
              ))}
            </div>

            <ol className="how__nav" aria-label="Steps">
              {STEPS.map((step, i) => (
                <li key={step.n}>
                  <button
                    type="button"
                    className="how__nav-btn"
                    aria-current={i === active ? 'step' : undefined}
                    onClick={() => goTo(i)}
                  >
                    <span className="mono">{step.n}</span>
                    <span className="visually-hidden">{step.title}</span>
                  </button>
                </li>
              ))}
            </ol>
          </div>

          <div className="how__right">
            <HowDiagram focus={current?.focus ?? []} groupRef={groupRef} uid={`${uid}-p`} zoom={zoomFor(0)} />
          </div>
        </div>
      </div>

      {/* stacked layout */}
      <div className="wrap how__stack">
        <Eyebrow tag="Exhibit B" label="How it works" />
        <h2 className="how__stack-title display">
          Five steps, one <span className="hedge">chain</span> of evidence.
        </h2>
        <ol className="how__list">
          {STEPS.map((step) => (
            <li key={step.n} className="how__item">
              <p className="how__numeral" aria-hidden="true">
                {step.n}
              </p>
              <h3 className="how__title display">
                <span className="visually-hidden">Step {step.n}: </span>
                {step.title}
              </h3>
              <p className="how__body mono">{step.body}</p>
              <HowDiagram focus={step.focus} uid={`${uid}-s${step.n}`} className="how__mini" />
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
