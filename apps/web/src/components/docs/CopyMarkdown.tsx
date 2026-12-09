'use client';

import { useRef, useState } from 'react';

/** "Copy as Markdown": the page's content as clean Markdown (made from the same data as the page; a diagram is its description). */
export function CopyMarkdown({ markdown }: { markdown: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = (next: 'done' | 'failed') => {
    setState(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 2200);
  };
  return (
    <button
      type="button"
      className="btn btn--small dx-mdcopy"
      onClick={() => {
        void navigator.clipboard.writeText(markdown).then(
          () => settle('done'),
          () => settle('failed'),
        );
      }}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
        <path d="M5.5 5.5h7v7h-7zM3.5 10.5v-7h7" fill="none" stroke="currentColor" strokeWidth="1.2" />
      </svg>
      {state === 'done' ? 'Copied as Markdown' : state === 'failed' ? 'Could not copy' : 'Copy as Markdown'}
      <span className="visually-hidden" role="status" aria-live="polite">
        {state === 'done' ? 'The page was copied to the clipboard as Markdown.' : ''}
      </span>
    </button>
  );
}
