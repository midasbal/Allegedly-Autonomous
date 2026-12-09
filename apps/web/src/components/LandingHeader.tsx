'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { ENTER_APP_HREF, NAV } from '@/lib/site';
import { Wordmark } from './Wordmark';

/**
 * The landing page's header. At the top of the page it is an open bar across the full width (wordmark, three section links,
 * the button, one hairline under it). After a short scroll it becomes a compact capsule near the top (wordmark and the button),
 * in one continuous CSS transition: width, radius, padding, background and the links fading out, all driven by `data-compact`.
 * On phones it is the capsule from the start, with a menu for the links. It is `position: fixed`, so nothing in the page moves.
 */
const COMPACT_AFTER = 48; // px scrolled before it becomes a capsule
const OPEN_BEFORE = 16; // and the way back: a gap, so it does not flutter at the threshold

export function LandingHeader() {
  const [compact, setCompact] = useState(false);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const headerRef = useRef<HTMLElement>(null);

  // scroll position decides the shape. The first reading happens before transitions are switched on, so a page that loads
  // already scrolled (a reload, a hash link) does not animate into place.
  useEffect(() => {
    let raf = 0;
    const read = () => {
      const y = window.scrollY;
      setCompact((was) => (was ? y > OPEN_BEFORE : y > COMPACT_AFTER));
    };
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(read);
    };
    read();
    const enable = requestAnimationFrame(() => setReady(true));
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(enable);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Escape closes the menu and returns focus to its button; a click outside closes it too
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (headerRef.current && !headerRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <header className="lh" ref={headerRef} data-compact={compact} data-ready={ready} data-open={open}>
      <div className="lh__bar">
        <Link
          href="/"
          className="lh__brand"
          aria-label="Allegedly Autonomous, home"
          onClick={() => setOpen(false)}
        >
          <Wordmark variant={1} />
        </Link>

        <nav className="lh__nav" aria-label="Main">
          <ul>
            {NAV.map((item) => (
              <li key={item.label}>
                <Link href={item.href}>{item.label}</Link>
              </li>
            ))}
          </ul>
        </nav>

        <button
          ref={toggleRef}
          type="button"
          className="lh__toggle"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="visually-hidden">{open ? 'Close menu' : 'Open menu'}</span>
          <span aria-hidden="true" className="lh__bars" data-open={open} />
        </button>

        <Link
          href={ENTER_APP_HREF}
          className="btn btn--accent btn--small lh__cta"
          onClick={() => setOpen(false)}
        >
          Enter app
          <span className="btn__arrow" aria-hidden="true">
            →
          </span>
        </Link>
      </div>

      <nav id={panelId} className="lh__panel" aria-label="Main, mobile" hidden={!open}>
        <ul>
          {NAV.map((item) => (
            <li key={item.label}>
              <Link href={item.href} onClick={() => setOpen(false)}>
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}
