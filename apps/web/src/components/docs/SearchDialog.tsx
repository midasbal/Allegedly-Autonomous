'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { GROUP_TITLE, type Group } from '@/lib/docs/model';
import { search, type SearchEntry } from '@/lib/docs/search';

// The search dialog (Ctrl K, Cmd K). The index is one static JSON file made at build time from every page's title, headings and
// text; it is fetched the first time the dialog opens. Nothing is sent anywhere. Arrow keys move, Enter opens, Escape closes.

function mark(text: string, terms: readonly string[]): ReactNode {
  if (terms.length === 0) return text;
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'ig');
  return text.split(re).map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="dx-mark">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

// The index is kept once fetched, for the life of the page.
let cachedIndex: SearchEntry[] | null = null;

/** The dialog. It is a new panel each time it opens, so the query and the selection start empty without an effect to reset them. */
export function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <SearchPanel onClose={onClose} /> : null;
}

function SearchPanel({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [entries, setEntries] = useState<SearchEntry[] | null>(cachedIndex);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  // the index is fetched on the first opening
  useEffect(() => {
    if (entries !== null || failed) return;
    let cancelled = false;
    void fetch('/docs/search-index.json')
      .then((r) => (r.ok ? (r.json() as Promise<SearchEntry[]>) : Promise.reject(new Error('index'))))
      .then((list) => {
        cachedIndex = list;
        if (!cancelled) setEntries(list);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [entries, failed]);

  // focus in, and back to where it was when the panel goes
  useEffect(() => {
    const opener = document.activeElement;
    input.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  const found = useMemo(() => (entries === null ? [] : search(entries, query, 14)), [entries, query]);
  const terms = useMemo(
    () =>
      query
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 0),
    [query],
  );

  // results grouped by User docs and Developer docs, in the order of the groups
  const groups = useMemo(() => {
    const order: Group[] = ['user', 'dev'];
    return order
      .map((g) => ({ group: g, items: found.filter((f) => f.entry.group === g) }))
      .filter((g) => g.items.length > 0);
  }, [found]);
  const flat = groups.flatMap((g) => g.items);

  const go = (i: number) => {
    const hit = flat[i];
    if (!hit) return;
    onClose();
    router.push(hit.entry.href);
  };

  return (
    <div className="dx-search" role="presentation">
      <button type="button" className="dx-search__scrim" aria-label="Close the search" onClick={onClose} />
      <div
        className="dx-search__panel"
        role="dialog"
        aria-modal="true"
        aria-label="Search the docs"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            setIndex((i) => Math.min(flat.length - 1, i + 1));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setIndex((i) => Math.max(0, i - 1));
          } else if (event.key === 'Enter') {
            event.preventDefault();
            go(index);
          } else if (event.key === 'Tab') {
            // the dialog is the input and its results: Tab stays on the input
            event.preventDefault();
            input.current?.focus();
          }
        }}
      >
        <div className="dx-search__field">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
            <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <path d="M10.6 10.6L14 14" stroke="currentColor" strokeWidth="1.2" />
          </svg>
          <input
            ref={input}
            className="dx-search__input"
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls="dx-search-results"
            aria-activedescendant={flat[index] ? `dx-hit-${index}` : undefined}
            aria-label="Search the docs"
            placeholder="Search the docs"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
          />
          <kbd className="mono" aria-hidden="true">
            ESC
          </kbd>
        </div>

        <div id="dx-search-results" className="dx-search__results" role="listbox" aria-label="Results">
          {failed ? (
            <p className="dx-search__note">
              The search index could not be loaded. The sidebar still has every page.
            </p>
          ) : entries === null ? (
            <p className="dx-search__note">Loading the index…</p>
          ) : query.trim() === '' ? (
            <p className="dx-search__note">
              Type a word: a page, a refusal code, a command, a field. Results come from every page of the
              docs.
            </p>
          ) : flat.length === 0 ? (
            <p className="dx-search__note">Nothing in the docs matches “{query}”.</p>
          ) : (
            groups.map((g) => (
              <div key={g.group} role="group" aria-label={GROUP_TITLE[g.group]}>
                <p className="dx-search__group mono">{GROUP_TITLE[g.group].toUpperCase()}</p>
                {g.items.map((hit) => {
                  const i = flat.indexOf(hit);
                  return (
                    <a
                      key={hit.entry.href + hit.entry.heading}
                      id={`dx-hit-${i}`}
                      role="option"
                      aria-selected={i === index}
                      href={hit.entry.href}
                      className="dx-hit"
                      data-active={i === index}
                      onMouseEnter={() => setIndex(i)}
                      onClick={(event) => {
                        event.preventDefault();
                        go(i);
                      }}
                    >
                      <span className="dx-hit__where mono">
                        {mark(hit.entry.page, terms)}
                        {hit.entry.heading ? <> / {mark(hit.entry.heading, terms)}</> : null}
                      </span>
                      <span className="dx-hit__snippet">{mark(hit.snippet, terms)}</span>
                    </a>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <p className="dx-search__foot mono" aria-hidden="true">
          <span>↑↓ MOVE</span>
          <span>ENTER OPEN</span>
          <span>ESC CLOSE</span>
        </p>
      </div>
    </div>
  );
}
