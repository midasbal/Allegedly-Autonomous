import Link from 'next/link';
import { MaskHeading } from '../MaskHeading';
import { Rule } from '../Rule';
import { GROUP_TITLE, blockHeadings, headingsOf, toMarkdown, type Block, type Page } from '@/lib/docs/model';
import { NAV_ITEMS, hrefOf, neighbours } from '@/lib/docs/nav';
import { REPO_FILE_BASE } from '@/lib/site';
import type { DocsFacts } from '@/lib/docs/facts';
import { CodeBlock } from './CodeBlock';
import { CopyMarkdown } from './CopyMarkdown';
import { Inline } from './Inline';
import { Toc } from './Toc';
import { VisualSlot } from './VisualSlot';

// One docs page: the header (group, title, summary, Copy as Markdown), the blocks, the source files, the previous and next cards,
// and the "On this page" column. Server-rendered from the page's data; the interactive parts are the client components.

function Blocks({ page, facts }: { page: Page; facts: DocsFacts }) {
  const marks = blockHeadings(page);
  return (
    <>
      {page.blocks.map((b: Block, i) => {
        switch (b.t) {
          case 'h2': {
            const { head, number } = marks[i]!;
            return (
              <div key={i} className="dx-h2">
                <p className="dx-h2__n mono" aria-hidden="true">
                  {String(number).padStart(2, '0')}
                </p>
                <h2 id={head.id} className="dx-h2__t">
                  <a className="dx-anchor" href={`#${head.id}`}>
                    <Inline text={b.text} />
                    <span className="visually-hidden"> (link to this section)</span>
                  </a>
                </h2>
                <Rule className="dx-h2__rule" />
              </div>
            );
          }
          case 'h3': {
            const { head } = marks[i]!;
            return (
              <h3 key={i} id={head.id} className="dx-h3">
                <a className="dx-anchor" href={`#${head.id}`}>
                  <Inline text={b.text} />
                  <span className="visually-hidden"> (link to this section)</span>
                </a>
              </h3>
            );
          }
          case 'p':
            return (
              <p key={i} className="dx-p">
                <Inline text={b.text} />
              </p>
            );
          case 'ul':
            return (
              <ul key={i} className="dx-list">
                {b.items.map((it, j) => (
                  <li key={j}>
                    <Inline text={it} />
                  </li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={i} className="dx-list dx-list--ordered">
                {b.items.map((it, j) => (
                  <li key={j}>
                    <Inline text={it} />
                  </li>
                ))}
              </ol>
            );
          case 'table':
            return (
              <div key={i} className="dx-table" role="region" aria-label={b.caption ?? 'Table'} tabIndex={0}>
                <table>
                  {b.caption ? <caption className="visually-hidden">{b.caption}</caption> : null}
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        <th key={j} scope="col" className="mono">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j}>
                        {r.map((c, k) => (
                          <td key={k}>
                            <Inline text={c} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'code':
            return <CodeBlock key={i} code={b.code} lang={b.lang} {...(b.title ? { title: b.title } : {})} />;
          case 'callout':
            return (
              <aside key={i} className="dx-callout" data-kind={b.kind}>
                <p className="dx-callout__tag mono">
                  {b.kind === 'proof' ? 'WHAT IT PROVES' : b.kind === 'limit' ? 'A LIMIT' : 'NOTE'}
                </p>
                <p className="dx-callout__title">{b.title}</p>
                <p className="dx-callout__text">
                  <Inline text={b.text} />
                </p>
              </aside>
            );
          case 'cards':
            return (
              <ul key={i} className="dx-cards">
                {b.items.map((c, j) => (
                  <li key={c.href}>
                    <Link href={c.href} className="dx-card">
                      <span className="dx-card__n mono" aria-hidden="true">
                        EXHIBIT {String(j + 1).padStart(2, '0')}
                      </span>
                      <span className="dx-card__t">{c.title}</span>
                      <span className="dx-card__x">
                        <Inline text={c.text} />
                      </span>
                      <span className="dx-card__go mono" aria-hidden="true">
                        OPEN →
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            );
          case 'visual':
            return <VisualSlot key={i} block={b} facts={facts} />;
          case 'source':
            return (
              <div key={i} className="dx-source">
                <p className="dx-source__t mono">SOURCE</p>
                <ul>
                  {b.files.map((f) => (
                    <li key={f}>
                      <a
                        href={`${REPO_FILE_BASE}/${f}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mono"
                      >
                        {f}
                        <span className="visually-hidden"> (opens in a new tab)</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            );
        }
      })}
    </>
  );
}

export function PageView({ page, facts, origin }: { page: Page; facts: DocsFacts; origin: string }) {
  const { prev, next } = neighbours(page.slug);
  const index = NAV_ITEMS.findIndex((n) => n.slug === page.slug) + 1;
  return (
    <div className="dx-page">
      <Toc headings={headingsOf(page)} />
      <article className="dx-article">
        <header className="dx-head">
          <p className="dx-head__tag mono">
            <span>{GROUP_TITLE[page.group].toUpperCase()}</span>
            <span className="dx-head__of">
              PAGE {String(index).padStart(2, '0')} OF {String(NAV_ITEMS.length).padStart(2, '0')}
            </span>
          </p>
          <MaskHeading as="h1" className="dx-head__title display" lines={[page.title]} duration={0.8} />
          <Rule className="dx-head__rule" delay={0.3} />
          <p className="dx-head__summary">
            <Inline text={page.summary} />
          </p>
          <CopyMarkdown markdown={toMarkdown(page, origin)} />
        </header>

        <div className="dx-body">
          <Blocks page={page} facts={facts} />
        </div>

        <nav className="dx-pn" aria-label="Previous and next page">
          {prev ? (
            <Link href={hrefOf(prev.slug)} className="dx-pn__card" rel="prev">
              <span className="dx-pn__dir mono">← PREVIOUS</span>
              <span className="dx-pn__t">{prev.title}</span>
            </Link>
          ) : (
            <span />
          )}
          {next ? (
            <Link href={hrefOf(next.slug)} className="dx-pn__card dx-pn__card--next" rel="next">
              <span className="dx-pn__dir mono">NEXT →</span>
              <span className="dx-pn__t">{next.title}</span>
            </Link>
          ) : (
            <span />
          )}
        </nav>
      </article>
    </div>
  );
}
