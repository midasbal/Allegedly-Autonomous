'use client';

import { SPONSORED_PHASES, clock, type SponsoredPhase } from '@/lib/app/case-model';
import { ccdTxUrl } from '@/lib/app/config';

/**
 * What a wait is waiting for, and for how long. Never a percentage (nothing here knows one), never a bare spinner: the label,
 * a clock, and for the sponsored calls the phases in order: which are behind, which is now, which are to come. The sweeping
 * hairline only says "still working"; it stops under reduced motion.
 */
export function Waiting({
  text,
  seconds,
  phase,
  tag,
  hash,
}: {
  text: string;
  seconds: number;
  /** the hash of the submitted transaction, once the wallet has sent it: named here, with the explorer link */
  hash?: string;
  /** set for a sponsored call */
  phase?: SponsoredPhase;
  /** a short line above, such as "Transaction 1 of 2" */
  tag?: string;
}) {
  const current = phase === undefined ? -1 : SPONSORED_PHASES.findIndex((p) => p.id === phase);
  return (
    <div className="wait" role="status" aria-live="polite">
      <div className="wait__head mono">
        <span className="wait__label">{tag ?? 'WAITING FOR'}</span>
        <span className="wait__clock" aria-label={`${seconds} seconds elapsed`}>
          {clock(seconds)}
        </span>
      </div>
      <p className="wait__text">{text}</p>
      <span className="wait__sweep" aria-hidden="true" />
      {hash ? (
        <p className="wait__tx mono">
          <span>Transaction</span>
          <a href={ccdTxUrl(hash)} target="_blank" rel="noopener noreferrer">
            {hash.slice(0, 10)}…{hash.slice(-6)}
            <span className="visually-hidden"> on the explorer (opens in a new tab)</span>
          </a>
          <span aria-hidden="true">↗</span>
        </p>
      ) : null}
      {phase !== undefined ? (
        <ol className="wait__phases" aria-label="Phases of the transaction">
          {SPONSORED_PHASES.map((p, i) => {
            const state = i < current ? 'done' : i === current ? 'now' : 'next';
            return (
              <li key={p.id} className="wait__phase mono" data-state={state}>
                <span className="wait__tick" aria-hidden="true" />
                {p.label}
                <span className="visually-hidden">
                  {state === 'done' ? ' (done)' : state === 'now' ? ' (now)' : ' (to come)'}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}
