'use client';

import { useState, useSyncExternalStore } from 'react';
import { SearchDialog } from './docs/SearchDialog';
import { NoticeLinks } from './NoticeLinks';

const noSubscription = () => () => undefined;

/**
 * The address that was asked for, shortened so that a long one cannot widen the card. React escapes it; it is only ever text.
 * The 404 is prerendered once for every unknown address, so the server cannot know it: the page reads it in the browser (the
 * server's answer is "this address"), which keeps the markup the same on both sides until the page is on screen.
 */
export function AskedAddress() {
  const path = useSyncExternalStore(
    noSubscription,
    () => window.location.pathname,
    () => '',
  );
  if (path === '') return <>this address</>;
  return <>{path.length > 44 ? `${path.slice(0, 43)}…` : path}</>;
}

/** The ways back from a page that does not exist: the site's own, and the docs search (the same dialog as in the docs). */
export function NotFoundActions() {
  const [search, setSearch] = useState(false);
  return (
    <>
      <NoticeLinks />
      <button type="button" className="btn" onClick={() => setSearch(true)} aria-haspopup="dialog">
        Search the docs
      </button>
      <SearchDialog open={search} onClose={() => setSearch(false)} />
    </>
  );
}
