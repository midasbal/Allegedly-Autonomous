'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LifecycleStage } from '@/lib/docs/diagrams';

// The lifecycle: five stages down a rail, each with a hairline glyph. A stage is revealed when it scrolls into view, one after the
// other as the page goes. Without script, and with reduced motion, every stage is simply there (the hidden state is only armed by
// the script, and only when motion is welcome).

function Glyph({ k }: { k: LifecycleStage['key'] }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'square' as const };
  return (
    <svg
      viewBox="0 0 56 56"
      width="56"
      height="56"
      aria-hidden="true"
      focusable="false"
      className="dx-life__glyph"
    >
      <rect x="1.5" y="1.5" width="53" height="53" fill="none" stroke="currentColor" strokeWidth="0.7" />
      {k === 'bind' && (
        <g {...common}>
          <circle cx="19" cy="28" r="7" />
          <path d="M26 28h18M38 28v7M44 28v5" />
          <circle cx="19" cy="28" r="2" />
        </g>
      )}
      {k === 'pay' && (
        <g {...common}>
          <circle cx="20" cy="28" r="8" />
          <path d="M17 28h6M20 25v6" />
          <path d="M32 28h14M41 23l5 5-5 5" />
        </g>
      )}
      {k === 'replay' && (
        <g {...common}>
          <path d="M40 22a14 14 0 1 0 2 10" />
          <path d="M42 14v9h-9" />
          <path d="M23 28l4 4 8-9" />
        </g>
      )}
      {k === 'revoke' && (
        <g {...common}>
          <circle cx="28" cy="28" r="13" />
          <path d="M19 37L37 19" />
          <circle cx="28" cy="28" r="2" />
        </g>
      )}
      {k === 'refuse' && (
        <g {...common}>
          <rect x="13" y="19" width="30" height="18" transform="rotate(-6 28 28)" />
          <path d="M20 24l16 8M36 24l-16 8" transform="rotate(-6 28 28)" />
        </g>
      )}
    </svg>
  );
}

export function LifecycleDiagram({ stages }: { stages: readonly LifecycleStage[] }) {
  const root = useRef<HTMLOListElement>(null);
  // Armed (the stages hidden until they come into view) only on the client, and only when motion is welcome: the server's answer is
  // "not armed", so without script every stage is there.
  const armed = useSyncExternalStore(
    () => () => undefined,
    () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window,
    () => false,
  );
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set());

  useEffect(() => {
    const list = root.current;
    if (!list || !armed) return;
    const io = new IntersectionObserver(
      (entries) => {
        setShown((prev) => {
          const next = new Set(prev);
          for (const e of entries)
            if (e.isIntersecting) next.add(Number((e.target as HTMLElement).dataset['i']));
          return next;
        });
      },
      { rootMargin: '0px 0px -18% 0px', threshold: 0.12 },
    );
    list.querySelectorAll('li').forEach((li) => io.observe(li));
    return () => io.disconnect();
  }, [armed]);

  return (
    <ol className="dx-life" ref={root} data-armed={armed}>
      {stages.map((s, i) => (
        <li key={s.key} className="dx-life__stage" data-i={i} data-shown={shown.has(i)} data-key={s.key}>
          <div className="dx-life__rail" aria-hidden="true">
            <span className="dx-life__stamp mono">{s.letter}</span>
            <span className="dx-life__line" />
          </div>
          <div className="dx-life__card">
            <div className="dx-life__head">
              <Glyph k={s.key} />
              <div>
                <p className="dx-life__n mono">
                  STAGE {i + 1} OF {stages.length}
                </p>
                <h3 className="dx-life__title">{s.title}</h3>
                <p className="dx-life__who mono">{s.who}</p>
              </div>
            </div>
            <p className="dx-life__does">{s.does}</p>
            <dl className="dx-life__facts">
              <div data-kind="proof">
                <dt className="mono">PROVES</dt>
                <dd>{s.proves}</dd>
              </div>
              <div data-kind="limit">
                <dt className="mono">DOES NOT PROVE</dt>
                <dd>{s.notProve}</dd>
              </div>
            </dl>
          </div>
        </li>
      ))}
    </ol>
  );
}
