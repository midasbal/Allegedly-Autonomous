'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { replayVerdict } from '@/lib/app/case-model';
import { toAppError } from '@/lib/app/errors';
import type { CheckLine } from '@/lib/app/journey';
import { Checks } from '../app/checks';
import { ReceiptView } from '../app/ReceiptView';

// A live replay of sample S5 inside the docs, with the verifier's own pieces: the same reader (the public node, then this site's
// relay), the same replay, the same list of checks and the same plain lines. It starts when the visitor presses the button, never on
// load. If the node does not answer, it says so and says that this is not a finding about the receipt.

const SAMPLE = '/samples/live-run-payment.json';

type State =
  | { s: 'idle' }
  | { s: 'running'; since: number }
  | { s: 'done'; receipt: unknown; ok: boolean; checks: CheckLine[]; relayed: number }
  | { s: 'failed'; why: string };

export function LiveReplay() {
  const [state, setState] = useState<State>({ s: 'idle' });
  const [seconds, setSeconds] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => void (timer.current && clearInterval(timer.current)), []);

  const run = async () => {
    const since = Date.now();
    setState({ s: 'running', since });
    setSeconds(0);
    timer.current = setInterval(() => setSeconds(Math.round((Date.now() - since) / 1000)), 1000);
    try {
      const response = await fetch(SAMPLE);
      if (!response.ok) throw new Error('the sample file could not be loaded');
      const receipt: unknown = await response.json();
      const [rep, chain] = await Promise.all([import('@/lib/app/replay'), import('@/lib/app/chain')]);
      const reader = chain.makeReader();
      const report = await rep.replayReceipt(receipt, reader);
      setState({
        s: 'done',
        receipt,
        ok: report.ok,
        checks: report.checks as CheckLine[],
        relayed: chain.relayReadsOf(reader),
      });
    } catch (error) {
      setState({ s: 'failed', why: toAppError(error, 'replay_failed').reason });
    } finally {
      if (timer.current) clearInterval(timer.current);
    }
  };

  const verdict = state.s === 'done' ? replayVerdict(state.checks, state.ok) : null;

  return (
    <div className="dx-live">
      <div className="dx-live__bar">
        <p className="dx-live__tag mono">SAMPLE S5 · FROM THE LIVE RUN ON 9 DECEMBER</p>
        <button
          type="button"
          className="btn btn--accent btn--small"
          onClick={() => void run()}
          disabled={state.s === 'running'}
        >
          {state.s === 'done' || state.s === 'failed' ? 'Replay again' : 'Replay it live'}
          <span className="btn__arrow" aria-hidden="true">
            →
          </span>
        </button>
      </div>
      <div className="dx-live__out" aria-live="polite">
        {state.s === 'idle' ? (
          <p className="dx-live__hint">
            Press the button and your browser reads Concordium testnet, at the block the receipt names, and
            compares every read with what the receipt recorded. Nothing is sent to us.
          </p>
        ) : null}
        {state.s === 'running' ? (
          <p className="dx-live__hint mono">
            Replaying: every chain read the receipt recorded, again, from a node… {seconds}s
          </p>
        ) : null}
        {state.s === 'failed' ? (
          <p className="dx-live__fallback">
            The replay could not complete here ({state.why}). The Concordium node sometimes does not answer a
            browser. That says nothing about the receipt: press the button again, or open it in the{' '}
            <Link className="dx-link" href="/app/verify">
              verifier
            </Link>
            , which does the same. The recorded replay is on the Evidence page.
          </p>
        ) : null}
        {state.s === 'done' ? (
          <>
            {verdict && verdict.kind === 'unreadable' ? (
              <p className="dx-live__fallback">
                The node did not answer for some reads, so some checks could not be made. That says nothing
                about the receipt: press the button again.
              </p>
            ) : null}
            {/* when the node did not answer, the card does not claim a failed replay: nothing was found against the receipt */}
            <ReceiptView
              receipt={state.receipt}
              {...(verdict && verdict.kind === 'unreadable'
                ? {}
                : { replay: state.ok ? ('pass' as const) : ('fail' as const) })}
              openLink={false}
            />
            {verdict && verdict.kind === 'unreadable' ? (
              <details className="dx-live__details">
                <summary className="mono">The checks that ran, and the reads that got no answer</summary>
                <Checks checks={state.checks} ok={state.ok} relayed={state.relayed} />
              </details>
            ) : (
              <Checks checks={state.checks} ok={state.ok} relayed={state.relayed} />
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
