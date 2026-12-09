import type { ReactNode } from 'react';

/**
 * The page of a notice (a page that does not exist, a page that failed): the site's receipt card with a stamp, one dry line, and
 * the ways back. It is used by the 404, by the error boundary and by the global one, so the three look like one thing. Nothing
 * here reads an error: the card says what kind of notice it is and never what went wrong inside.
 */
export interface NoticeRow {
  label: string;
  value: ReactNode;
  wide?: boolean;
}

/** A machine-readable line of the card: 44 characters, padded with the filler the passport format uses. */
export const mrzLine = (text: string): string =>
  text
    .toUpperCase()
    .replace(/[^A-Z0-9<]/g, '<')
    .padEnd(44, '<')
    .slice(0, 44);

export function NoticeCard({
  title,
  code,
  kind,
  stamp,
  rows,
  mrz,
}: {
  title: string;
  code: string;
  kind: string;
  /** the stamp, one word to a line */
  stamp: readonly string[];
  rows: readonly NoticeRow[];
  mrz: readonly [string, string];
}) {
  return (
    <article className="receipt nt__card" aria-label={`${title}: ${stamp.join(' ').toLowerCase()}`}>
      <header className="receipt__head mono">
        <span className="receipt__title">{title}</span>
        <span>{code}</span>
      </header>
      <p className="receipt__kind mono">{kind}</p>
      <p
        className="receipt__stamp nt__stamp mono"
        role="img"
        aria-label={`Verdict: ${stamp.join(' ').toLowerCase()}`}
      >
        {stamp.map((word, i) => (
          <span key={i}>{word}</span>
        ))}
      </p>
      <dl className="receipt__grid">
        {rows.map((row) => (
          <div key={row.label} className={`receipt__cell${row.wide ? ' receipt__cell--wide' : ''}`}>
            <dt>{row.label}</dt>
            <dd className="mono">{row.value}</dd>
          </div>
        ))}
      </dl>
      <p className="receipt__mrz mono" aria-hidden="true">
        <span>{mrz[0]}</span>
        <span>{mrz[1]}</span>
      </p>
    </article>
  );
}

export function NoticePage({
  tag,
  status,
  title,
  line,
  actions,
  card,
}: {
  tag: string;
  status: string;
  title: string;
  line: string;
  actions: ReactNode;
  card: ReactNode;
}) {
  return (
    <section className="nt" aria-labelledby="nt-title">
      <div className="nt__copy">
        <p className="nt__tag mono">
          <span>{tag}</span>
          <span>{status}</span>
        </p>
        <h1 id="nt-title" className="nt__title display">
          {title}
        </h1>
        <p className="nt__line">{line}</p>
        <div className="nt__actions">{actions}</div>
      </div>
      {card}
    </section>
  );
}
