'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { GITHUB_URL } from '@/lib/site';
import { NAV_GROUPS, hrefOf } from '@/lib/docs/nav';
import { SearchDialog } from './SearchDialog';

// The docs' frame: the left sidebar (search, "Open app", two groups, GitHub) and, on a phone and a tablet, the same sidebar as a
// drawer. Ctrl K and Cmd K open the search from anywhere in the docs.

function isMac(): boolean {
  return (
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  );
}

function SidebarBody({
  current,
  onSearch,
  onNavigate,
}: {
  current: string;
  onSearch: () => void;
  onNavigate?: () => void;
}) {
  const mac = useSyncExternalStore(
    () => () => undefined,
    isMac,
    () => false,
  );
  return (
    <div className="dx-side__inner">
      <div className="dx-side__top">
        <button type="button" className="dx-search-trigger" onClick={onSearch}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
            <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <path d="M10.6 10.6L14 14" stroke="currentColor" strokeWidth="1.2" />
          </svg>
          <span>
            Search<span className="visually-hidden"> the docs</span>
          </span>
          <kbd className="mono" aria-hidden="true">
            {mac ? '⌘ K' : 'Ctrl K'}
          </kbd>
          <span className="visually-hidden">. Shortcut: {mac ? 'Command K' : 'Control K'}</span>
        </button>
        <Link href="/app" className="btn btn--accent btn--small dx-side__app" onClick={onNavigate}>
          Open app
          <span className="btn__arrow" aria-hidden="true">
            →
          </span>
        </Link>
      </div>

      <nav className="dx-nav" aria-label="Docs">
        {NAV_GROUPS.map((g) => (
          <div key={g.group} className="dx-nav__group">
            <h2 className="dx-nav__heading mono">{g.title}</h2>
            <ul>
              {g.items.map((item) => (
                <li key={item.slug}>
                  <Link
                    href={hrefOf(item.slug)}
                    className="dx-nav__link"
                    aria-current={current === item.slug ? 'page' : undefined}
                    onClick={onNavigate}
                  >
                    <span className="dx-nav__mark" aria-hidden="true" />
                    {item.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="dx-side__bottom">
        <a href={GITHUB_URL} className="dx-side__github mono" target="_blank" rel="noopener noreferrer">
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false">
            <path
              fill="currentColor"
              d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"
            />
          </svg>
          GitHub
          <span className="visually-hidden"> (opens in a new tab)</span>
        </a>
      </div>
    </div>
  );
}

export function DocsShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const current = pathname === '/docs' ? 'introduction' : pathname.replace(/^\/docs\//, '').split('/')[0]!;
  // the drawer is open for the page it was opened on: a new page closes it, with no effect needed
  const [drawerFor, setDrawerFor] = useState<string | null>(null);
  const drawer = drawerFor === pathname;
  const setDrawer = useCallback((open: boolean) => setDrawerFor(open ? pathname : null), [pathname]);
  const [search, setSearch] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);

  const openSearch = useCallback(() => setSearch(true), []);

  // Ctrl K and Cmd K, anywhere in the docs
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearch((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // the drawer: Escape closes it, Tab stays inside it, and the page behind it does not scroll
  useEffect(() => {
    if (!drawer) return;
    const panel = drawerRef.current;
    const focusable = () =>
      [...(panel?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])') ?? [])].filter(
        (el) => el.offsetParent !== null,
      );
    focusable()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawer(false);
        openerRef.current?.focus();
      }
      if (event.key === 'Tab') {
        const items = focusable();
        const first = items[0];
        const last = items.at(-1);
        if (first && last && event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (first && last && !event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [drawer, setDrawer]);

  return (
    <div className="dx">
      <aside className="dx-side" aria-label="Docs navigation">
        <SidebarBody current={current} onSearch={openSearch} />
      </aside>

      <div className="dx-bar">
        <button
          ref={openerRef}
          type="button"
          className="dx-bar__menu mono"
          aria-expanded={drawer}
          aria-controls="dx-drawer"
          onClick={() => setDrawer(true)}
        >
          <span className="dx-bar__bars" aria-hidden="true" />
          DOCS MENU
        </button>
        <button type="button" className="dx-bar__search mono" onClick={openSearch}>
          SEARCH
          <span className="visually-hidden"> the docs</span>
        </button>
      </div>

      {drawer ? (
        <div className="dx-drawer" id="dx-drawer">
          <button
            type="button"
            className="dx-drawer__scrim"
            aria-label="Close the docs menu"
            onClick={() => setDrawer(false)}
          />
          <div
            ref={drawerRef}
            className="dx-drawer__panel"
            role="dialog"
            aria-modal="true"
            aria-label="Docs menu"
          >
            <button type="button" className="dx-drawer__close mono" onClick={() => setDrawer(false)}>
              CLOSE
              <span className="visually-hidden"> the docs menu</span>
            </button>
            <SidebarBody
              current={current}
              onSearch={() => {
                setDrawer(false);
                setSearch(true);
              }}
              onNavigate={() => setDrawer(false)}
            />
          </div>
        </div>
      ) : null}

      <div className="dx-main">{children}</div>

      <SearchDialog open={search} onClose={() => setSearch(false)} />
    </div>
  );
}
