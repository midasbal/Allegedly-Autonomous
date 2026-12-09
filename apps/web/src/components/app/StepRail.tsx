'use client';

import type { CSSProperties } from 'react';
import { STEPS } from '@/lib/app/journey';
import { copyOf, doneCount, railMark, refusalOutcome, type UiStatus } from '@/lib/app/case-model';
import { useCase } from './case-context';

const STATUS_WORD: Record<UiStatus, string> = {
  todo: 'To do',
  active: 'Active',
  done: 'Done',
  refused: 'Refused',
  blocked: 'Not yet possible',
};

/**
 * The marker of a step. The last step, when it ends in the refusal it was meant to end in, is not a cross (a judge reads a
 * cross as failed): it is a seal impression, a ring with a tick inside, in the verdict colour, and it is labelled.
 */
function Marker({ status, letter, stamp }: { status: UiStatus; letter: string; stamp: boolean }) {
  if (stamp)
    return (
      <span
        className="rail__marker"
        data-status={status}
        data-stamp="true"
        role="img"
        aria-label="Refused, as expected"
      >
        <svg viewBox="0 0 16 16" width="16" height="16" focusable="false" aria-hidden="true">
          <circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" strokeWidth="1.1" />
          <circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" strokeWidth="0.6" />
          <path
            d="M5.4 8.2l1.8 1.8 3.4-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="square"
          />
        </svg>
      </span>
    );
  return (
    <span className="rail__marker" data-status={status} aria-hidden="true">
      {status === 'done' ? (
        <svg viewBox="0 0 16 16" width="14" height="14" focusable="false">
          <path
            d="M3.5 8.5l3 3 6-7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="square"
          />
        </svg>
      ) : status === 'refused' ? (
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
  const outcome = refusalOutcome(c.journey);
  // a finished case shows its last step, even when it is opened again without the wallets, and counts all eight (its connection is
  // behind it, as the first step's mark already says)
  const closed = c.done.refusal && outcome === 'refused';
  const count = closed ? STEPS.length : doneCount(c.done);
  const progress = STEPS.length > 1 ? Math.min(1, count / (STEPS.length - 1)) : 0;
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
            const finished = c.statuses[step.id] === 'done';
            const mark = railMark(step.id, c.statuses[step.id], c.journey);
            const status = mark.status;
            const stamp = mark.stamp;
            const copy = copyOf(step.id);
            const clickable = finished || step.id === c.active;
            const isShown = shown === step.id;
            return (
              <li key={step.id} className="rail__step" data-status={status} data-shown={isShown}>
                <button
                  type="button"
                  className="rail__item"
                  aria-current={isShown ? 'step' : undefined}
                  aria-disabled={clickable ? undefined : true}
                  onClick={() => {
                    if (!clickable) return;
                    c.setReview(finished && step.id !== c.active ? step.id : null);
                  }}
                >
                  <Marker status={status} letter={copy.letter} stamp={stamp} />
                  <span className="rail__text">
                    <span className="rail__name">{step.title}</span>
                    <span className="rail__state mono" {...(stamp ? { 'aria-hidden': true } : {})}>
                      {stamp ? 'Refused, as expected' : STATUS_WORD[status]}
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
