'use client';

import { useEffect, useState } from 'react';
import { callApi, type SponsorInfo } from '@/lib/app/api';

/**
 * The one live number of the stats strip: how many sponsored transactions the sponsor can still pay for today, from
 * GET /sponsor/info through the site's own forwarder (the same call the app makes). It is asked once, when the strip is on screen;
 * if the service does not answer, the cell says so quietly and the page is otherwise whole.
 */
export function LiveBudget() {
  const [state, setState] = useState<
    { s: 'loading' } | { s: 'ok'; left: number; exhausted: boolean } | { s: 'off' }
  >({
    s: 'loading',
  });
  useEffect(() => {
    let cancelled = false;
    void callApi<SponsorInfo>('GET', 'sponsor/info')
      .then((a) => {
        if (cancelled) return;
        const budget = a.body?.budget;
        setState(
          budget && typeof budget.remainingCount === 'number'
            ? { s: 'ok', left: budget.remainingCount, exhausted: budget.exhausted }
            : { s: 'off' },
        );
      })
      .catch(() => !cancelled && setState({ s: 'off' }));
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <div className="dx-stat" data-live={state.s}>
      <p className="dx-stat__v display" aria-live="polite">
        {state.s === 'ok'
          ? state.left.toLocaleString('en-US')
          : state.s === 'loading'
            ? '…'
            : 'not reachable'}
      </p>
      <p className="dx-stat__l">
        {state.s === 'ok' && state.exhausted
          ? 'sponsored transactions left today: the sponsor has reached its limit'
          : 'sponsored transactions the sponsor can still pay for today'}
      </p>
      <p className="dx-stat__n mono">LIVE · GET /sponsor/info</p>
    </div>
  );
}
