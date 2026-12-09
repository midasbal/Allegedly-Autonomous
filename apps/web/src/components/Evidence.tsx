import { FACTS, RECEIPT, RECEIPT_SOURCE, RECEIPT_SOURCE_URL, SETTLEMENT_URL } from '@/lib/facts';
import { CountUp } from './CountUp';
import { Eyebrow } from './Eyebrow';
import { MaskHeading } from './MaskHeading';
import { ReceiptCard } from './ReceiptCard';
import { Reveal } from './Reveal';
import { Rule } from './Rule';

export function Evidence() {
  return (
    <section id="evidence" className="section evidence" aria-labelledby="evidence-title">
      <Rule className="section__rule" />
      <div className="wrap">
        <Eyebrow tag="Exhibit D" label="Evidence" />
        <MaskHeading
          id="evidence-title"
          className="evidence__title display"
          lines={[
            'A real receipt,',
            <span key="b" className="hedge">
              as recorded.
            </span>,
          ]}
        />

        <div className="evidence__grid">
          <div className="evidence__doc">
            <Reveal>
              <ReceiptCard />
            </Reveal>
            <Reveal delay={0.1}>
              <div className="evidence__check">
                <p className="evidence__check-label mono">Check it yourself</p>
                <code className="evidence__cmd">pnpm allegedly replay c-settle-receipt.json</code>
                <p className="evidence__links mono">
                  Receipt file:{' '}
                  <a href={RECEIPT_SOURCE_URL} target="_blank" rel="noopener noreferrer">
                    {RECEIPT_SOURCE}
                    <span className="visually-hidden"> (opens in a new tab)</span>
                  </a>
                </p>
                <p className="evidence__links mono">
                  Settlement:{' '}
                  <a href={SETTLEMENT_URL} target="_blank" rel="noopener noreferrer">
                    {RECEIPT.settlementTx.slice(0, 10)}&hellip;{RECEIPT.settlementTx.slice(-6)} on BaseScan
                    <span className="visually-hidden"> (opens in a new tab)</span>
                  </a>
                </p>
              </div>
            </Reveal>
          </div>

          <ul className="evidence__facts">
            {FACTS.map((fact, i) => (
              <li key={fact.source}>
                <Reveal delay={0.08 * i}>
                  <p className="fact__value display">
                    <CountUp value={Number(fact.value.replace(/,/g, ''))} />
                  </p>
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
      </div>
    </section>
  );
}
