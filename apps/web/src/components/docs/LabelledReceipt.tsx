'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import { baseTxUrl } from '@/lib/app/config';
import { keyOwnerLine, receiptFields, ringTextOf, verdictMeaning } from '@/lib/app/receipt-fields';
import { mrzFor } from '@/lib/mrz';
import type { ReceiptPart } from '@/lib/docs/receipt-parts';
import { SealMark } from '../SealMark';

// A real receipt as the card, with every part labelled. Hover or focus a part (or pick it in the list) and the panel says what it is,
// where it sits in the receipt's JSON, and what the real receipt holds there. The card is the app's own (the same classes).

const short = (value: string, head = 8, tail = 5) =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;

interface Ctx {
  active: string;
  setActive: (id: string) => void;
  part: (id: string) => ReceiptPart;
}
const PartContext = createContext<Ctx | null>(null);

/** A labelled part of the card: a button that makes its explanation the one in the panel. (A top-level component, so it keeps its focus.) */
function Hot({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  const c = useContext(PartContext)!;
  const p = c.part(id);
  return (
    <button
      type="button"
      className={`dx-part${className ? ` ${className}` : ''}`}
      data-active={c.active === id}
      aria-pressed={c.active === id}
      aria-label={`${p.n}. ${p.label}`}
      onMouseEnter={() => c.setActive(id)}
      onFocus={() => c.setActive(id)}
      onClick={() => c.setActive(id)}
    >
      <span className="dx-part__n mono" aria-hidden="true">
        {p.n}
      </span>
      {children}
    </button>
  );
}

export function LabelledReceipt({
  receipt,
  parts,
  values,
}: {
  receipt: unknown;
  parts: readonly ReceiptPart[];
  /** the value of each part in this receipt, by part id (null: not in the receipt) */
  values: Readonly<Record<string, string | null>>;
}) {
  const [active, setActive] = useState('verdict');
  const f = receiptFields(receipt);
  if (f === null) return null;
  const part = (id: string): ReceiptPart => parts.find((p) => p.id === id)!;
  const at = parts.find((p) => p.id === active)!;
  const none = <span className="receipt__none">none</span>;

  const [mrz1, mrz2] = mrzFor({
    id: f.id,
    blockHeight: f.blockHeight,
    amountRaw: f.amountRaw ?? '0',
    payerAddress: f.payer ?? '0x00000000',
    verdict: f.reason,
    rail: 'BASESEPOLIA',
  });
  const ownerValue = f.owner ? `${short(f.owner, 8, 5)} (Concordium)` : (keyOwnerLine(f) ?? none);

  return (
    <PartContext.Provider value={{ active, setActive, part }}>
      <div className="dx-rc">
        <article
          className="receipt receipt--view dx-rc__card"
          aria-label="A real receipt, with its parts labelled"
        >
          <SealMark className="receipt__seal" size="21rem" mark="currentColor" text={ringTextOf(f)} />
          <header className="receipt__head mono">
            <span className="receipt__title">RECEIPT</span>
            <Hot id="id" className="dx-part--inline">
              {f.id.slice(0, 8).toUpperCase()}
            </Hot>
          </header>
          <Hot id="notice" className="dx-part--block">
            <span className="receipt__kind mono">Resolution receipt. Not proof of payment.</span>
          </Hot>
          <Hot id="verdict" className="dx-part--stamp">
            <span className={`receipt__stamp mono${f.accountable ? '' : ' receipt__stamp--refused'}`}>
              {(f.accountable ? 'accountable' : 'refused').toUpperCase()}
            </span>
          </Hot>
          {verdictMeaning(f) ? <p className="receipt__meaning">{verdictMeaning(f)}</p> : null}
          <dl className="receipt__grid">
            <div className="receipt__cell">
              <dt>Rail</dt>
              <dd className="mono">
                <Hot id="rail" className="dx-part--inline">
                  {f.network ?? none}
                </Hot>
              </dd>
            </div>
            <div className="receipt__cell">
              <dt>Amount</dt>
              <dd className="mono">
                <Hot id="amount" className="dx-part--inline">
                  {f.amountDisplay ?? none}
                </Hot>
              </dd>
            </div>
            <div className="receipt__cell">
              <dt>Payer key</dt>
              <dd className="mono">
                <Hot id="payer" className="dx-part--inline">
                  {f.payer ? short(f.payer, 6, 4) : none}
                </Hot>
              </dd>
            </div>
            <div className="receipt__cell">
              <dt>Owner</dt>
              <dd className="mono">
                <Hot id="owner" className="dx-part--inline">
                  {ownerValue}
                </Hot>
              </dd>
            </div>
            <div className="receipt__cell">
              <dt>Agent token</dt>
              <dd className="mono">
                <Hot id="token" className="dx-part--inline">
                  {f.agentToken ?? none}
                </Hot>
              </dd>
            </div>
            <div className="receipt__cell">
              <dt>Verdict</dt>
              <dd className="mono">{f.accountable ? 'accountable' : `${f.decision}: ${f.reason}`}</dd>
            </div>
            <div className="receipt__cell">
              <dt>Finalized block</dt>
              <dd className="mono">
                <Hot id="block" className="dx-part--inline">
                  {f.blockHeight ? Number(f.blockHeight).toLocaleString('en-US') : none}
                </Hot>
              </dd>
            </div>
            <div className="receipt__cell">
              <dt>Time (UTC)</dt>
              <dd className="mono">
                <Hot id="time" className="dx-part--inline">
                  {f.blockTime ? `${f.blockTime.slice(0, 10)} ${f.blockTime.slice(11, 19)}` : none}
                </Hot>
              </dd>
            </div>
            <div className="receipt__cell receipt__cell--wide">
              <dt>Receipt id</dt>
              <dd className="mono receipt__hash">{f.id}</dd>
            </div>
            <div className="receipt__cell receipt__cell--wide">
              <dt>Settlement transaction</dt>
              <dd className="mono receipt__hash">
                {f.settlementTx ? (
                  <Hot id="settlement" className="dx-part--inline">
                    {short(f.settlementTx, 18, 10)}
                  </Hot>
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
              <Hot id="signature" className="dx-part--inline">
                Signed by the recorder
              </Hot>
              <span className="mono receipt__true-note">{f.recorder ? short(f.recorder, 6, 4) : 'none'}</span>
            </li>
            <li>
              <span aria-hidden="true" className="receipt__tick receipt__tick--no" />
              <Hot id="replayed" className="dx-part--inline">
                Not replayed yet
              </Hot>
              <span className="mono receipt__true-note">in this browser</span>
            </li>
          </ul>
          <Hot id="mrz" className="dx-part--block dx-part--mrz">
            <span className="receipt__mrz mono">
              <span>{mrz1}</span>
              <span>{mrz2}</span>
            </span>
          </Hot>
        </article>

        <div className="dx-rc__side">
          <div className="dx-rc__panel" aria-live="polite">
            <p className="dx-rc__ptag mono">
              PART {at.n} OF {parts.length}
            </p>
            <h3 className="dx-rc__ptitle">{at.label}</h3>
            <p>{at.text}</p>
            {at.path ? (
              <p className="dx-rc__path mono">
                <span>IN THE JSON</span> <code>{at.path}</code>
              </p>
            ) : (
              <p className="dx-rc__path mono">
                <span>IN THE JSON</span> not in the receipt
              </p>
            )}
            {values[at.id] ? (
              <p className="dx-rc__value mono">
                <span>IN THIS RECEIPT</span> {values[at.id]}
              </p>
            ) : null}
            {at.id === 'settlement' && f.settlementTx ? (
              <p>
                <a
                  href={baseTxUrl(f.settlementTx)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="dx-link"
                >
                  The transaction on BaseScan
                  <span className="visually-hidden"> (opens in a new tab)</span>
                </a>
              </p>
            ) : null}
          </div>
          <ol className="dx-rc__list" aria-label="All the parts">
            {parts.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="dx-rc__item"
                  data-active={active === p.id}
                  onClick={() => setActive(p.id)}
                  onFocus={() => setActive(p.id)}
                  onMouseEnter={() => setActive(p.id)}
                >
                  <span className="mono">{String(p.n).padStart(2, '0')}</span> {p.label}
                </button>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </PartContext.Provider>
  );
}
