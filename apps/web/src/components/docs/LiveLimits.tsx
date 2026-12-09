'use client';

import { useEffect, useState } from 'react';
import { callApi, sponsorDailyLimits, type SponsorDailyLimits, type SponsorInfo } from '@/lib/app/api';

/**
 * What the running service allows a sponsor to pay for in a rolling day, read from GET /sponsor/info through the site's own
 * forwarder (`limits.sponsoredPerDay`). The deployment sets these with its own variables, so the page does not write a number of
 * its own: the code's defaults are in the text, and this is the service's answer, asked once when it is on screen. If the service
 * does not answer, or does not report the limits, it says so and the page is otherwise whole.
 */
export function LiveLimits() {
  const [state, setState] = useState<
    { s: 'loading' } | { s: 'ok'; limits: SponsorDailyLimits } | { s: 'off' }
  >({
    s: 'loading',
  });
  useEffect(() => {
    let cancelled = false;
    void callApi<SponsorInfo>('GET', 'sponsor/info')
      .then((a) => {
        if (cancelled) return;
        const limits = sponsorDailyLimits(a.body);
        setState(limits ? { s: 'ok', limits } : { s: 'off' });
      })
      .catch(() => !cancelled && setState({ s: 'off' }));
    return () => {
      cancelled = true;
    };
  }, []);
  const cell = (label: string, value: string) => (
    <div className="dx-livelimits__cell" key={label}>
      <dt>{label}</dt>
      <dd className="display">{value}</dd>
    </div>
  );
  return (
    <div className="dx-livelimits" data-live={state.s} aria-live="polite">
      {state.s === 'ok' ? (
        <dl className="dx-livelimits__grid">
          {cell('per account, a rolling day', String(state.limits.account))}
          {cell('per client address, a rolling day', String(state.limits.client))}
          {cell('in all, a rolling day', String(state.limits.global))}
        </dl>
      ) : (
        <p className="dx-livelimits__off">
          {state.s === 'loading'
            ? 'Asking the service for its limits…'
            : 'The service did not report its limits just now. The defaults in the code are in the table above.'}
        </p>
      )}
      <p className="dx-livelimits__n mono">LIVE · GET /sponsor/info · limits.sponsoredPerDay</p>
    </div>
  );
}
