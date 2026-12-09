'use client';

import { useSyncExternalStore } from 'react';
import { ACCENTS, applyAccent, currentAccent, type Accent } from '@/lib/accent';

const SWATCH: Record<Accent, string> = {
  yellow: '#E8B931',
  ochre: '#C99A2E',
  ultramarine: '#3B5BDB',
  verdigris: '#4FA3A0',
};

// follow the attribute on <html>, whoever sets it (this switcher, the boot script, or a query parameter)
function subscribe(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-accent'] });
  return () => observer.disconnect();
}

/** A small switcher for the accent: the whole site changes at once, on this page and on every other. */
export function AccentSwitcher() {
  const active = useSyncExternalStore(subscribe, currentAccent, () => 'yellow' as Accent);

  return (
    <div className="switcher" role="group" aria-label="Accent colour">
      {ACCENTS.map((accent) => (
        <button
          key={accent}
          type="button"
          className="switcher__btn mono"
          aria-pressed={active === accent}
          onClick={() => applyAccent(accent)}
        >
          <span className="switcher__chip" style={{ background: SWATCH[accent] }} aria-hidden="true" />
          {accent}
          {accent === 'yellow' ? <span className="switcher__default">default</span> : null}
        </button>
      ))}
    </div>
  );
}
