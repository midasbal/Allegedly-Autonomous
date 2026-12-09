import { FACTS, RECEIPT, RECEIPT_SOURCE, RECEIPT_SOURCE_URL, SETTLEMENT_URL } from '@/lib/facts';
import { Eyebrow } from './Eyebrow';
import { Reveal } from './Reveal';

const short = (value: string, head = 8, tail = 5) =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;

/** "2026-12-02T20:42:48.605Z" -> "2026-12-02 20:42:48 UTC" */
const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;

export function Evidence() {
  const blockHeight = Number(RECEIPT.blockHeight).toLocaleString('en-US');

  return (
    <section id="evidence" className="section evidence" aria-labelledby="evidence-title">
      <div className="wrap">
        <Eyebrow tag="Exhibit D" label="Evidence" />
        <Reveal>
          <h2 id="evidence-title" className="evidence__title display">
            A real receipt, <span className="hedge">as recorded</span>.
          </h2>
        </Reveal>

        <div className="evidence__grid">
          <Reveal className="evidence__card-wrap">
            <article className="receipt" aria-label="Receipt of a settled testnet payment">
              <header className="receipt__head mono">
                <span>RECEIPT / D-1</span>
                <span>{RECEIPT.blockSlotTime.slice(0, 10)}</span>
              </header>

              <p className="receipt__amount">
                <span className="receipt__figure">0.001</span>{' '}
                <span className="receipt__unit mono">USDC</span>
              </p>
              <p className="receipt__rail mono">{RECEIPT.rail}</p>

              <p className="receipt__stamp mono" role="img" aria-label={`Verdict: ${RECEIPT.verdict}`}>
                {RECEIPT.verdict.toUpperCase()}
              </p>

              <dl className="receipt__rows">
                <div>
                  <dt>Payer key</dt>
                  <dd className="mono">{short(RECEIPT.payerAddress, 6, 4)}</dd>
                </div>
                <div>
                  <dt>Owner</dt>
                  <dd className="mono">{short(RECEIPT.ownerAccount, 8, 5)} (Concordium)</dd>
                </div>
                <div>
                  <dt>Agent</dt>
                  <dd className="mono">CIS-8004 token {RECEIPT.agentToken}</dd>
                </div>
                <div>
                  <dt>Finalized block</dt>
                  <dd className="mono">
                    {blockHeight}, {utc(RECEIPT.blockSlotTime)}
                  </dd>
                </div>
                <div>
                  <dt>Receipt id</dt>
                  <dd className="mono receipt__hash">{RECEIPT.id}</dd>
                </div>
                <div>
                  <dt>Settlement</dt>
                  <dd className="mono">
                    <a href={SETTLEMENT_URL} target="_blank" rel="noopener noreferrer">
                      {short(RECEIPT.settlementTx, 10, 6)}
                      <span className="visually-hidden"> on BaseScan (opens in a new tab)</span>
                      <span aria-hidden="true"> &#8599;</span>
                    </a>
                  </dd>
                </div>
              </dl>

              <footer className="receipt__foot">
                <p className="receipt__label mono">Check it yourself</p>
                <code className="receipt__cmd">pnpm allegedly replay c-settle-receipt.json</code>
                <p className="receipt__note mono">
                  Testnet. The owner&rsquo;s identity is self-asserted.{' '}
                  <a href={RECEIPT_SOURCE_URL} target="_blank" rel="noopener noreferrer">
                    The receipt file
                    <span className="visually-hidden"> (opens in a new tab)</span>
                  </a>
                </p>
              </footer>
            </article>
          </Reveal>

          <ul className="evidence__facts">
            {FACTS.map((fact, i) => (
              <li key={fact.source}>
                <Reveal delay={0.08 * i}>
                  <p className="fact__value display">{fact.value}</p>
                  <p className="fact__label">{fact.label}</p>
                  <p className="fact__note mono">{fact.note}</p>
                  <p className="fact__source mono">
                    Source: <span>{fact.source}</span>
                  </p>
                </Reveal>
              </li>
            ))}
          </ul>
        </div>

        <p className="evidence__path mono">
          Receipt file: <span>{RECEIPT_SOURCE}</span>
        </p>
      </div>
    </section>
  );
}
