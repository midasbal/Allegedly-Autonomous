import Link from 'next/link';
import { baseTxUrl } from '@/lib/app/config';
import { keyOwnerLine, railName, receiptFields, ringTextOf, verdictMeaning } from '@/lib/app/receipt-fields';
import { mrzFor } from '@/lib/mrz';
import { SealMark } from '../SealMark';

const short = (value: string, head = 8, tail = 5) =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;

/**
 * The passport-style receipt card, for any receipt the app holds (the landing page's card is the same design for one fixed
 * receipt). Every value is read from the receipt itself; a field the receipt does not have is shown as "none", never made up.
 * `replay` is what this browser's replay said, when it has run: the card never claims a check that has not been made.
 */
export function ReceiptView({
  receipt,
  replay,
  title = 'RECEIPT',
  openLink = true,
}: {
  receipt: unknown;
  replay?: 'pass' | 'fail';
  title?: string;
  /** the "Open in the verifier" link: on every card of the app, but not on the verifier's own result */
  openLink?: boolean;
}) {
  const f = receiptFields(receipt);
  if (f === null) return <p className="mono">This is not a receipt this page can read.</p>;
  const none = <span className="receipt__none">none</span>;
  const keyOwner = keyOwnerLine(f);
  const meaning = verdictMeaning(f);
  const [mrz1, mrz2] = mrzFor({
    id: f.id,
    blockHeight: f.blockHeight,
    amountRaw: f.amountRaw ?? '0',
    payerAddress: f.payer ?? '0x00000000',
    verdict: f.reason,
    rail: railName(f.network),
  });

  const pairs: readonly { label: string; value: React.ReactNode }[] = [
    { label: 'Rail', value: f.network ?? none },
    { label: 'Amount', value: f.amountDisplay ?? none },
    { label: 'Payer key', value: f.payer ? short(f.payer, 6, 4) : none },
    f.owner || keyOwner === null
      ? { label: 'Owner', value: f.owner ? `${short(f.owner, 8, 5)} (Concordium)` : none }
      : { label: 'Key owner', value: keyOwner },
    { label: 'Agent token', value: f.agentToken ?? none },
    { label: 'Verdict', value: f.accountable ? 'accountable' : `${f.decision}: ${f.reason}` },
    { label: 'Finalized block', value: f.blockHeight ? Number(f.blockHeight).toLocaleString('en-US') : none },
    { label: 'Time (UTC)', value: f.blockTime ? utc(f.blockTime) : none },
  ];

  return (
    <article
      className="receipt receipt--view"
      aria-label={f.accountable ? 'Receipt of an accountable payment' : 'Receipt of a refusal'}
    >
      <SealMark className="receipt__seal" size="21rem" mark="currentColor" text={ringTextOf(f)} />
      <header className="receipt__head mono">
        <span className="receipt__title">{title}</span>
        <span>{f.id.slice(0, 8).toUpperCase()}</span>
      </header>
      <p className="receipt__kind mono">Resolution receipt. Not proof of payment.</p>
      <p
        className={`receipt__stamp mono${f.accountable ? '' : ' receipt__stamp--refused'}`}
        role="img"
        aria-label={`Verdict: ${f.accountable ? 'accountable' : f.reason}`}
      >
        {(f.accountable ? 'accountable' : 'refused').toUpperCase()}
      </p>
      {meaning ? <p className="receipt__meaning">{meaning}</p> : null}
      <dl className="receipt__grid">
        {pairs.map((pair) => (
          <div key={pair.label} className="receipt__cell">
            <dt>{pair.label}</dt>
            <dd className="mono">{pair.value}</dd>
          </div>
        ))}
        <div className="receipt__cell receipt__cell--wide">
          <dt>Receipt id</dt>
          <dd className="mono receipt__hash">{f.id}</dd>
        </div>
        <div className="receipt__cell receipt__cell--wide">
          <dt>Settlement transaction</dt>
          <dd className="mono receipt__hash">
            {f.settlementTx ? (
              <a href={baseTxUrl(f.settlementTx)} target="_blank" rel="noopener noreferrer">
                {f.settlementTx}
                <span className="visually-hidden"> on BaseScan (opens in a new tab)</span>
              </a>
            ) : (
              none
            )}
          </dd>
        </div>
      </dl>
      <hr className="receipt__rule" />
      <ul className="receipt__true" aria-label="What is true about this receipt">
        <li>
          <span
            aria-hidden="true"
            className={`receipt__tick${f.recorderSigned ? '' : ' receipt__tick--no'}`}
          />
          {f.recorderSigned ? 'Signed by the recorder' : 'No recorder signature'}
          <span className="mono receipt__true-note">{f.recorder ? short(f.recorder, 6, 4) : 'none'}</span>
        </li>
        <li>
          <span aria-hidden="true" className={`receipt__tick${f.settlementTx ? '' : ' receipt__tick--no'}`} />
          {f.settlementTx ? 'Settlement named, as an addendum' : 'No settlement named'}
          <span className="mono receipt__true-note">{f.settlementTx ? 'Base Sepolia' : 'none'}</span>
        </li>
        <li>
          <span
            aria-hidden="true"
            className={`receipt__tick${replay === 'pass' ? '' : ' receipt__tick--no'}`}
          />
          {replay === undefined
            ? 'Not replayed yet'
            : replay === 'pass'
              ? 'Replayed here: every check passed'
              : 'Replayed here: a check failed'}
          <span className="mono receipt__true-note">in this browser</span>
        </li>
      </ul>
      {openLink ? (
        <p className="receipt__open">
          <Link href={`/app/verify?receipt=${f.id}`} className="receipt__open-link mono">
            Open in the verifier
            <span className="btn__arrow" aria-hidden="true">
              →
            </span>
          </Link>
        </p>
      ) : null}
      <p className="receipt__mrz mono" aria-label="Machine-readable line">
        <span>{mrz1}</span>
        <span>{mrz2}</span>
      </p>
    </article>
  );
}
