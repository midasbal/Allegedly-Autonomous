import type { Block } from '@/lib/docs/model';
import type { DocsFacts } from '@/lib/docs/facts';
import { fmt } from '@/lib/docs/facts';
import { architecture, lifecycleStages } from '@/lib/docs/diagrams';
import { receiptParts, valueAt } from '@/lib/docs/receipt-parts';
import { CHECK_NOTE_LIST } from '@/lib/app/check-notes';
import { STEP_COPY } from '@/lib/app/case-model';
import { messageFor, REFUSAL_GROUPS } from '@/lib/app/refusals';
import { ReceiptView } from '../app/ReceiptView';
import payment from '../../../public/samples/live-run-payment.json';
import refusal from '../../../public/samples/live-run-refusal.json';
import { ArchitectureDiagram } from './ArchitectureDiagram';
import { LabelledReceipt } from './LabelledReceipt';
import { LifecycleDiagram } from './LifecycleDiagram';
import { LiveBudget } from './LiveBudget';
import { LiveLimits } from './LiveLimits';
import { LiveReplay } from './LiveReplay';

// The named visuals of the docs. Each is one block of a page; the block's `md` is its text in "Copy as Markdown".

function Stats({ f }: { f: DocsFacts }) {
  const cell = (v: string, l: string, n: string) => (
    <div className="dx-stat" key={l}>
      <p className="dx-stat__v display">{v}</p>
      <p className="dx-stat__l">{l}</p>
      <p className="dx-stat__n mono">{n}</p>
    </div>
  );
  return (
    <div className="dx-stats">
      {cell(
        String(f.n.receipts),
        'receipts in the evidence folder, each with its id and signature checked',
        'evidence/',
      )}
      {cell(
        String(f.n.txTotal),
        `recorded transactions: ${f.n.txBase} on Base Sepolia, ${f.n.txCcd} on Concordium testnet`,
        'evidence/README.md',
      )}
      {cell(
        String(f.n.evidenceFiles),
        'files in the evidence folder, each in the manifest with its SHA-256',
        'evidence/manifest.json',
      )}
      {cell(
        String(f.n.liveChecks),
        'checks in a replay of the live payment receipt',
        'evidence/live-run-2026-12-09/',
      )}
      {cell(
        fmt(f.n.tests),
        `tests in the last full run recorded (${f.testsDate}): ${f.n.testsFailed} failing, ${f.n.testsSkipped} skipped`,
        'evidence/test-runs/summary.md',
      )}
      <LiveBudget />
    </div>
  );
}

function RefusalTable() {
  return (
    <div className="dx-refusals">
      {REFUSAL_GROUPS.map((g) => (
        <section key={g.id} className="dx-refusals__group" aria-labelledby={`rg-${g.id}`}>
          <h3 id={`rg-${g.id}`} className="dx-h3">
            {g.title}
          </h3>
          <p className="dx-p">{g.summary}</p>
          <div className="dx-table" role="region" aria-label={g.title} tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th scope="col" className="mono">
                    CODE
                  </th>
                  <th scope="col" className="mono">
                    WHAT IT MEANS
                  </th>
                  <th scope="col" className="mono">
                    WHAT TO DO
                  </th>
                </tr>
              </thead>
              <tbody>
                {g.codes.map((code) => {
                  const m = messageFor(code);
                  return (
                    <tr key={code} id={`code-${code}`}>
                      <td>
                        <code className="dx-code">{code}</code>
                      </td>
                      <td>{m.title}</td>
                      <td>{m.next}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}

function CheckTable() {
  return (
    <div
      className="dx-table"
      role="region"
      aria-label="Warnings and skips of a replay, explained"
      tabIndex={0}
    >
      <table>
        <thead>
          <tr>
            <th scope="col" className="mono">
              CHECK
            </th>
            <th scope="col" className="mono">
              RESULT
            </th>
            <th scope="col" className="mono">
              WHEN
            </th>
            <th scope="col" className="mono">
              WHAT IT MEANS
            </th>
          </tr>
        </thead>
        <tbody>
          {CHECK_NOTE_LIST.map((c, i) => (
            <tr key={i}>
              <td>
                <code className="dx-code">{c.check}</code>
              </td>
              <td className="mono">{c.result.toUpperCase()}</td>
              <td>{c.reason ?? 'any reason'}</td>
              <td>{c.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AppSteps({ f }: { f: DocsFacts }) {
  return (
    <ol className="dx-steps" aria-label={`The ${f.n.appSteps} steps of the app`}>
      {STEP_COPY.map((s) => (
        <li key={s.id} className="dx-steps__item">
          <span className="dx-steps__letter mono" aria-hidden="true">
            {s.letter}
          </span>
          <div>
            <p className="dx-steps__t">{s.lines.join(' ')}</p>
            <p className="dx-steps__x">{s.sentence}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function VisualSlot({ block, facts }: { block: Extract<Block, { t: 'visual' }>; facts: DocsFacts }) {
  let body: React.ReactNode = null;
  switch (block.name) {
    case 'lifecycle':
      body = <LifecycleDiagram stages={lifecycleStages(facts)} />;
      break;
    case 'architecture': {
      const a = architecture(facts);
      body = <ArchitectureDiagram zones={a.zones} nodes={a.nodes} edges={a.edges} />;
      break;
    }
    case 'receipt-labelled': {
      const parts = receiptParts();
      const values = Object.fromEntries(parts.map((p) => [p.id, valueAt(payment, p.path)]));
      body = <LabelledReceipt receipt={payment} parts={parts} values={values} />;
      break;
    }
    case 'receipt-pair':
      body = (
        <div className="dx-pair">
          <div>
            <p className="dx-pair__tag mono">AN ACCOUNTABLE PAYMENT</p>
            <ReceiptView receipt={payment} openLink={false} />
          </div>
          <div>
            <p className="dx-pair__tag mono">THE SAME KEY, AFTER ITS AGENT WAS REVOKED</p>
            <ReceiptView receipt={refusal} title="REFUSAL" openLink={false} />
          </div>
        </div>
      );
      break;
    case 'live-replay':
      body = <LiveReplay />;
      break;
    case 'refusal-table':
      body = <RefusalTable />;
      break;
    case 'check-table':
      body = <CheckTable />;
      break;
    case 'stats':
      body = <Stats f={facts} />;
      break;
    case 'live-limits':
      body = <LiveLimits />;
      break;
    case 'app-steps':
      body = <AppSteps f={facts} />;
      break;
  }
  return (
    <figure className="dx-visual" data-name={block.name}>
      <figcaption className="dx-visual__cap mono">{block.label.toUpperCase()}</figcaption>
      {body}
    </figure>
  );
}
