'use client';

import type { ReactNode } from 'react';
import { baseTxUrl, ccdTxUrl } from '@/lib/app/config';
import type { AppError } from '@/lib/app/errors';
import type { CheckLine, StepStatus, TxEvidence } from '@/lib/app/journey';
import { messageFor } from '@/lib/app/refusals';

export const STATUS_TEXT: Record<StepStatus, string> = {
  todo: 'To do',
  active: 'In progress',
  done: 'Done',
  refused: 'Refused',
};

export function StatusChip({ status }: { status: StepStatus }) {
  return (
    <span className="chip mono" data-status={status}>
      <span className="chip__dot" aria-hidden="true" />
      {STATUS_TEXT[status]}
    </span>
  );
}

export function StepCard({
  letter,
  title,
  status,
  children,
}: {
  letter: string;
  title: string;
  status: StepStatus;
  children: ReactNode;
}) {
  return (
    <section className="step" data-status={status} aria-labelledby={`step-${letter}`}>
      <header className="step__head">
        <span className="step__letter mono" aria-hidden="true">
          {letter.toUpperCase()}
        </span>
        <h2 id={`step-${letter}`} className="step__title display">
          {title}
        </h2>
        <StatusChip status={status} />
      </header>
      <div className="step__body">{children}</div>
    </section>
  );
}

/** A refusal or failure, explained in plain English, with what to do next and the code for anyone who wants it. */
export function ErrorNote({ error }: { error: AppError | undefined }) {
  if (error === undefined) return null;
  const message = messageFor(error.reason);
  return (
    <div className="note note--refused" role="alert">
      <p className="note__title">{message.title}</p>
      <p className="note__next">{message.next}</p>
      <p className="note__code mono">
        {error.reason}
        {error.detail ? `: ${error.detail}` : ''}
      </p>
    </div>
  );
}

export function Progress({ text, seconds }: { text: string; seconds: number }) {
  return (
    <p className="progress mono" role="status">
      <span className="progress__dot" aria-hidden="true" />
      {text}
      <span className="progress__time">{seconds}s</span>
    </p>
  );
}

const short = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;

/** A transaction with its explorer link. `chain` picks the explorer. */
export function TxLine({
  label,
  evidence,
  chain = 'ccd',
}: {
  label: string;
  evidence: TxEvidence | { hash: string; block?: string | null; costMicroCcd?: string | null };
  chain?: 'ccd' | 'base';
}) {
  const url = chain === 'ccd' ? ccdTxUrl(evidence.hash) : baseTxUrl(evidence.hash);
  return (
    <p className="evidence-line mono">
      <span className="evidence-line__label">{label}</span>
      <a href={url} target="_blank" rel="noopener noreferrer">
        {short(evidence.hash)}
        <span className="visually-hidden"> on the explorer (opens in a new tab)</span>
      </a>
      {evidence.costMicroCcd ? (
        <span className="evidence-line__note">
          paid by the sponsor:{' '}
          {(Number(evidence.costMicroCcd) / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')} CCD
        </span>
      ) : null}
    </p>
  );
}

export function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <p className="evidence-line mono">
      <span className="evidence-line__label">{label}</span>
      <span className="evidence-line__value">{value}</span>
    </p>
  );
}

const RESULT_TEXT: Record<CheckLine['result'], string> = {
  pass: 'PASS',
  fail: 'FAIL',
  warn: 'WARN',
  skip: 'SKIP',
};

/** Every check of a replay, with its result and what it compared. */
export function Checks({ checks, ok }: { checks: readonly CheckLine[]; ok: boolean }) {
  const counts = (['pass', 'warn', 'skip', 'fail'] as const).map(
    (r) => `${checks.filter((c) => c.result === r).length} ${r}`,
  );
  return (
    <div className="checks">
      <p className="checks__summary mono" data-ok={ok}>
        {ok ? 'REPLAY PASSED' : 'REPLAY FAILED'}: {counts.join(', ')}
      </p>
      <ul className="checks__list">
        {checks.map((c) => (
          <li key={c.name} className="check" data-result={c.result}>
            <span className="check__result mono">{RESULT_TEXT[c.result]}</span>
            <span className="check__name mono">{c.name}</span>
            <span className="check__detail">{c.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
