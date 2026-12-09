'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { ENTER_APP_HREF, NAV } from '@/lib/site';
import { Wordmark } from './Wordmark';

/** The floating header. Simple on purpose: it will be redesigned. */
export function Header() {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const headerRef = useRef<HTMLElement>(null);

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
    <header className="header" ref={headerRef}>
      <div className="header__bar">
        <Link
          href="/"
          className="header__brand"
          aria-label="Allegedly Autonomous, home"
          onClick={() => setOpen(false)}
        >
          <Wordmark variant={1} />
        </Link>

        <nav className="header__nav" aria-label="Main">
          <ul>
            {NAV.map((item) => (
              <li key={item.label}>
                {item.external ? (
                  <a href={item.href} target="_blank" rel="noopener noreferrer">
                    {item.label}
                  </a>
                ) : (
                  <Link href={item.href}>{item.label}</Link>
                )}
              </li>
            ))}
          </ul>
        </nav>

        <Link href={ENTER_APP_HREF} className="btn btn--accent btn--small header__cta">
          Enter app
        </Link>

        <button
          ref={toggleRef}
          type="button"
          className="header__toggle"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="visually-hidden">{open ? 'Close menu' : 'Open menu'}</span>
          <span aria-hidden="true" className="header__bars" data-open={open} />
        </button>
      </div>

      <nav id={panelId} className="header__panel" aria-label="Main, mobile" data-open={open} hidden={!open}>
        <ul>
          {NAV.map((item) => (
            <li key={item.label}>
              {item.external ? (
                <a href={item.href} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
                  {item.label}
                </a>
              ) : (
                <Link href={item.href} onClick={() => setOpen(false)}>
                  {item.label}
                </Link>
              )}
            </li>
          ))}
          <li>
            <Link href={ENTER_APP_HREF} className="btn btn--accent" onClick={() => setOpen(false)}>
              Enter app
            </Link>
          </li>
        </ul>
      </nav>
    </header>
  );
}
