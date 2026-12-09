import { RECEIPT } from '@/lib/facts';
import { receiptMrz } from '@/lib/mrz';
import { SealMark } from './SealMark';

const short = (value: string, head = 8, tail = 5) =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;

/** "2026-12-02T20:42:48.605Z" -> "2026-12-02 20:42:48" */
const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;

/**
 * A real receipt set as a document, in the spirit of a passport data page: a header line, a grid of label and value
 * pairs, a dashed divider, what is true about it, and a machine-readable line at the bottom. Flat: no gradient, no
 * glow. Every value is checked against the receipt file by apps/web/test/site-facts.test.ts.
 */
export function ReceiptCard() {
  const [mrz1, mrz2] = receiptMrz();
  const blockHeight = Number(RECEIPT.blockHeight).toLocaleString('en-US');

  const pairs: readonly { label: string; value: string }[] = [
    { label: 'Rail', value: 'x402 exact, Base Sepolia' },
    { label: 'Amount', value: RECEIPT.amountDisplay },
    { label: 'Payer key', value: short(RECEIPT.payerAddress, 6, 4) },
    { label: 'Owner', value: `${short(RECEIPT.ownerAccount, 8, 5)} (Concordium)` },
    { label: 'Agent token', value: RECEIPT.agentToken },
    { label: 'Verdict', value: RECEIPT.verdict },
    { label: 'Finalized block', value: blockHeight },
    { label: 'Time (UTC)', value: utc(RECEIPT.blockSlotTime) },
  ];

  return (
    <article className="receipt" aria-label="Receipt of a settled testnet payment">
      <SealMark className="receipt__seal" size="21rem" mark="currentColor" />

      <header className="receipt__head mono">
        <span className="receipt__title">RECEIPT</span>
        <span>EXHIBIT D-1</span>
      </header>
      <p className="receipt__kind mono">Resolution receipt. Not proof of payment.</p>

      <p className="receipt__stamp mono" role="img" aria-label={`Verdict: ${RECEIPT.verdict}`}>
        {RECEIPT.verdict.toUpperCase()}
      </p>

      <dl className="receipt__grid">
        {pairs.map((pair) => (
          <div key={pair.label} className="receipt__cell">
            <dt>{pair.label}</dt>
            <dd className="mono">{pair.value}</dd>
          </div>
        ))}
        <div className="receipt__cell receipt__cell--wide">
          <dt>Receipt id</dt>
          <dd className="mono receipt__hash">{RECEIPT.id}</dd>
        </div>
        <div className="receipt__cell receipt__cell--wide">
          <dt>Settlement transaction</dt>
          <dd className="mono receipt__hash">{RECEIPT.settlementTx}</dd>
        </div>
      </dl>

      <hr className="receipt__rule" />

      <ul className="receipt__true" aria-label="What is true about this receipt">
        <li>
          <span aria-hidden="true" className="receipt__tick" />
          Signed by the recorder
          <span className="mono receipt__true-note">{short(RECEIPT.recorder, 6, 4)}</span>
        </li>
        <li>
          <span aria-hidden="true" className="receipt__tick" />
          Id is the SHA-256 of its body
          <span className="mono receipt__true-note">RFC 8785</span>
        </li>
        <li>
          <span aria-hidden="true" className="receipt__tick" />
          Settlement named, as an addendum
          <span className="mono receipt__true-note">Base Sepolia</span>
        </li>
      </ul>

      <p className="receipt__mrz mono" aria-label="Machine-readable line">
        <span>{mrz1}</span>
        <span>{mrz2}</span>
      </p>
    </article>
  );
}
