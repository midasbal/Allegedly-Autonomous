import type { CSSProperties } from 'react';
import { explainCheck } from '@/lib/app/check-notes';
import type { CheckLine } from '@/lib/app/journey';

// The list of checks of a replay. It holds nothing of the case file (no context, no state), so the docs show it too.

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
