'use client';

import type { CSSProperties } from 'react';
import { STEPS } from '@/lib/app/journey';
import { copyOf, doneCount, refusalOutcome, type UiStatus } from '@/lib/app/case-model';
import { useCase } from './case-context';

const STATUS_WORD: Record<UiStatus, string> = {
  todo: 'To do',
  active: 'Active',
  done: 'Done',
  refused: 'Refused',
  blocked: 'Not yet possible',
};

function Marker({ status, letter, stamp }: { status: UiStatus; letter: string; stamp: boolean }) {
  return (
    <span className="rail__marker" data-status={status} aria-hidden="true">
      {status === 'done' && !stamp ? (
        <svg viewBox="0 0 16 16" width="14" height="14" focusable="false">
          <path
            d="M3.5 8.5l3 3 6-7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="square"
          />
        </svg>
      ) : status === 'refused' || (status === 'done' && stamp) ? (
        <svg viewBox="0 0 16 16" width="13" height="13" focusable="false">
          <path
            d="M4 4l8 8M12 4l-8 8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="square"
          />
        </svg>
      ) : (
        <span className="mono">{letter}</span>
      )}
    </span>
  );
}

/** The confirmation of "start over": inline, with what it does and what it does not do. */
export function ResetControl({ className }: { className?: string }) {
  const c = useCase();
  return (
    <div className={`reset${className ? ` ${className}` : ''}`}>
      {c.confirmingReset ? (
        <div className="reset__confirm" role="group" aria-label="Confirm start over">
          <p className="reset__text">
            Forget the saved progress in this browser? Nothing on any chain changes.
          </p>
          <div className="reset__buttons">
            <button type="button" className="btn btn--small btn--ink-line" onClick={c.startOver}>
              Start over
            </button>
            <button type="button" className="btn btn--small" onClick={() => c.setConfirmingReset(false)}>
              Keep going
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="reset__open mono"
          disabled={c.busy !== null}
          onClick={() => c.setConfirmingReset(true)}
        >
          Start over
        </button>
      )}
    </div>
  );
}

/**
 * The steps A to H as a timeline. On a desktop it is a vertical rail; below 1024 px the same list is a horizontal strip.
 * A hairline connects the markers and fills as steps are done. A finished step can be opened again (a review in the stage);
 * a step not yet reached cannot.
 */
export function StepRail() {
  const c = useCase();
  const count = doneCount(c.done);
  const progress = STEPS.length > 1 ? Math.min(1, count / (STEPS.length - 1)) : 0;
  const outcome = refusalOutcome(c.journey);
  // a finished case shows its last step, even when it is opened again without the wallets
  const closed = c.done.refusal && outcome === 'refused';
  const shown = c.review ?? (closed ? 'refusal' : c.active);

  return (
    <nav className="rail" aria-label="The eight steps" style={{ '--p': progress } as CSSProperties}>
      <p className="rail__title mono">
        CASE FILE{' '}
        <span>
          {count} of {STEPS.length}
        </span>
      </p>
      <div className="rail__body">
        <span className="rail__line" aria-hidden="true">
          <span className="rail__fill" />
        </span>
        <ol className="rail__list">
          {STEPS.map((step) => {
            const status = c.statuses[step.id];
            const copy = copyOf(step.id);
            const clickable = status === 'done' || step.id === c.active;
            const isShown = shown === step.id;
            const stamp = step.id === 'refusal' && status === 'done' && outcome === 'refused';
            return (
              <li key={step.id} className="rail__step" data-status={status} data-shown={isShown}>
                <button
                  type="button"
                  className="rail__item"
                  aria-current={isShown ? 'step' : undefined}
                  aria-disabled={clickable ? undefined : true}
                  onClick={() => {
                    if (!clickable) return;
                    c.setReview(status === 'done' && step.id !== c.active ? step.id : null);
                  }}
                >
                  <Marker status={status} letter={copy.letter} stamp={stamp} />
                  <span className="rail__text">
                    <span className="rail__name">{step.title}</span>
                    <span className="rail__state mono">
                      {stamp ? 'Refused, as it should be' : STATUS_WORD[status]}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      <p className="rail__now mono" aria-hidden="true">
        {copyOf(shown).letter} · {STEPS.find((s) => s.id === shown)?.title}
      </p>
      <ResetControl className="reset--rail" />
    </nav>
  );
}
