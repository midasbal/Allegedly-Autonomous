'use client';

import { useId, useState } from 'react';

/**
 * The network switch: a segmented pill with a mark and two options. Testnet is selected and raised. Mainnet is disabled, and
 * it says why in a tooltip that opens on hover and on keyboard focus, stays open while the pointer is on it, and closes on Escape.
 * What the tooltip says is what the README says: the mainnet registries are read, nothing is sent to mainnet.
 */
export function NetworkSwitch() {
  const tipId = useId();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = (hover || focus) && !dismissed;

  const show = (which: 'hover' | 'focus', value: boolean) => {
    if (which === 'hover') setHover(value);
    else setFocus(value);
    if (!value) setDismissed(false);
  };

  return (
    <div className="ns" role="group" aria-label="Network">
      <span className="ns__mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.2">
          <circle cx="12" cy="12" r="9.5" />
          <circle cx="12" cy="12" r="5.5" />
          <path d="M12 9.5v5M9.5 12h5" />
          <circle cx="12" cy="2.5" r="1.4" fill="var(--accent)" stroke="none" />
        </svg>
      </span>
      <button type="button" className="ns__opt" aria-pressed="true" data-selected="true">
        <span className="ns__dot" aria-hidden="true" />
        Testnet
      </button>
      <span
        className="ns__wrap"
        onMouseEnter={() => show('hover', true)}
        onMouseLeave={() => show('hover', false)}
      >
        {/* aria-disabled, not disabled: a disabled button cannot take focus, and the keyboard needs the tooltip too */}
        <button
          type="button"
          className="ns__opt"
          aria-disabled="true"
          aria-describedby={tipId}
          onFocus={() => show('focus', true)}
          onBlur={() => show('focus', false)}
          onClick={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setDismissed(true);
          }}
        >
          Mainnet
        </button>
        <span id={tipId} role="tooltip" className="ns__tip" data-open={open}>
          <span className="ns__tip-tag mono">MAINNET · READ ONLY</span>
          <span className="ns__tip-body">
            Mainnet is not open for writing here. The mainnet registries are already read, and nothing is sent
            to mainnet. Sponsored writes and payments run on testnet only, for now.
          </span>
        </span>
      </span>
    </div>
  );
}
