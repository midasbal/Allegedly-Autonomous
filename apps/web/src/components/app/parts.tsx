'use client';

import type { CSSProperties, ReactNode } from 'react';
import { baseTxUrl, ccdTxUrl } from '@/lib/app/config';
import type { CheckLine, TxEvidence } from '@/lib/app/journey';
import { replayVerdict } from '@/lib/app/case-model';
import { explainCheck } from '@/lib/app/check-notes';
import { useCase } from './case-context';
import { Notice } from './notify';

// Small pieces shared by the stage, the evidence column and the verifier.

const short = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;

/** The CCD amount a sponsor paid, in CCD, from micro-CCD. */
export const ccdFee = (micro: string): string =>
  (Number(micro) / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '');

/** A transaction with its explorer link and, for a Concordium transaction, the fee our sponsor paid. */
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
    <p className="kv mono">
      <span className="kv__label">{label}</span>
      <span className="kv__value">
        <a href={url} target="_blank" rel="noopener noreferrer">
          {short(evidence.hash)}
          <span className="visually-hidden"> on the explorer (opens in a new tab)</span>
        </a>
        {evidence.costMicroCcd ? (
          <span className="kv__note"> paid by the sponsor: {ccdFee(evidence.costMicroCcd)} CCD</span>
        ) : null}
      </span>
    </p>
  );
}

/** A labelled value. With `copy`, a small button puts the full value on the clipboard (and says so in a toast). */
export function Fact({ label, value, copy }: { label: string; value: ReactNode; copy?: string }) {
  const c = useCase();
  return (
    <p className="kv mono">
      <span className="kv__label">{label}</span>
      <span className="kv__value">
        {value}
        {copy ? (
          <button
            type="button"
            className="kv__copy"
            onClick={() => c.copy(copy, label)}
            aria-label={`Copy ${label}`}
          >
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">
              <path d="M5.5 5.5h7v7h-7zM3.5 10.5v-7h7" fill="none" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </button>
        ) : null}
      </span>
    </p>
  );
}

/** The notice for a replay that did not pass: a real difference, or only reads the node did not answer (not a finding). */
export function ReplayNotice({ replay }: { replay: { ok: boolean; checks: readonly CheckLine[] } }) {
  const verdict = replayVerdict(replay.checks, replay.ok);
  if (verdict.kind === 'pass') return null;
  return verdict.kind === 'unreadable' ? (
    <Notice
      kind="warning"
      title="The node did not answer for some reads."
      body={`${verdict.unreadable} of the checks could not be made, because the public Concordium node did not answer your browser (it sometimes drops a request). That says nothing about the receipt. Replay again.`}
    />
  ) : (
    <Notice
      kind="warning"
      title="The replay found a difference."
      body="At least one check did not match. A failed check is a finding, not a fault of this page: read it below."
    />
  );
}

const RESULT_TEXT: Record<CheckLine['result'], string> = {
  pass: 'PASS',
  fail: 'FAIL',
  warn: 'WARN',
  skip: 'SKIP',
};

/** The plain-language line under a warning or a skip, or null (a pass and a fail need none). */
const plain = (c: CheckLine): string | null => explainCheck(c.name, c.result, c.detail);

export function countsOf(checks: readonly CheckLine[]): string {
  return (['pass', 'warn', 'skip', 'fail'] as const)
    .map((r) => `${checks.filter((c) => c.result === r).length} ${r}`)
    .join(', ');
}

/**
 * Every check of a replay, with its result and what it compared. The checks are revealed one after another, a short stagger
 * from the top: the replay returns them all together, so this is how the finished list is shown, not a live stream.
 */
export function Checks({
  checks,
  ok,
  relayed = 0,
}: {
  checks: readonly CheckLine[];
  ok: boolean;
  /** how many of the replay's reads went through this site's relay to the node */
  relayed?: number;
}) {
  return (
    <div className="checks">
      <p className="checks__summary mono" data-ok={ok}>
        {ok ? 'REPLAY PASSED' : 'REPLAY FAILED'}: {countsOf(checks)}
      </p>
      {relayed > 0 ? (
        <p className="checks__relay mono">
          Some reads ({relayed}) went through this site’s relay to the same Concordium node, because the node
          did not answer your browser directly. The relay only passes the node’s answers on, and the page pins
          the testnet genesis hash, so it cannot read another chain.
        </p>
      ) : null}
      <ul className="checks__list">
        {checks.map((c, i) => (
          <li
            key={c.name}
            className="check"
            data-result={c.result}
            style={{ '--i': Math.min(i, 24) } as CSSProperties}
          >
            <span className="check__result mono">{RESULT_TEXT[c.result]}</span>
            <span className="check__name mono">{c.name}</span>
            <span className="check__detail">{c.detail}</span>
            {plain(c) ? <span className="check__plain">{plain(c)}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
