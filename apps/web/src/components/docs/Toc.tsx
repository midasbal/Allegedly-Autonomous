'use client';

import { useEffect, useState } from 'react';
import type { Heading } from '@/lib/docs/model';

/**
 * "On this page": the page's headings, with the one in view marked. On a wide screen it is a column at the right; on a phone
 * and a tablet it folds into a collapsible list at the top of the page. The section in view is the last heading that has passed
 * the line a little under the top of the window.
 */
export function Toc({ headings }: { headings: readonly Heading[] }) {
  const [active, setActive] = useState<string | null>(headings[0]?.id ?? null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (headings.length === 0) return;
    const elements = headings
      .map((h) => document.getElementById(h.id))
      .filter((el): el is HTMLElement => el !== null);
    const read = () => {
      const line = window.innerHeight * 0.22;
      let current = elements[0]?.id ?? null;
      for (const el of elements) if (el.getBoundingClientRect().top <= line) current = el.id;
      // at the very end of the page the last heading is the one, even if it never reaches the line
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4)
        current = elements.at(-1)?.id ?? current;
      setActive(current);
    };
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(read);
    };
    read();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [headings]);

  if (headings.length === 0) return null;
  const list = (
    <ol className="dx-toc__list">
      {headings.map((h) => (
        <li key={h.id} data-level={h.level}>
          <a
            href={`#${h.id}`}
            className="dx-toc__link"
            aria-current={active === h.id ? 'location' : undefined}
            onClick={() => setOpen(false)}
          >
            {h.text}
          </a>
        </li>
      ))}
    </ol>
  );
  return (
    <nav className="dx-toc" aria-label="On this page">
      <button
        type="button"
        className="dx-toc__toggle mono"
        aria-expanded={open}
        aria-controls="dx-toc-body"
        onClick={() => setOpen((v) => !v)}
      >
        <span>ON THIS PAGE</span>
        <span aria-hidden="true" className="dx-toc__chev" data-open={open} />
      </button>
      <p className="dx-toc__title mono">ON THIS PAGE</p>
      <div id="dx-toc-body" className="dx-toc__body" data-open={open}>
        {list}
      </div>
    </nav>
  );
}
