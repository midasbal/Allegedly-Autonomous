'use client';

import * as m from 'motion/react-m';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { baseTxUrl } from '@/lib/app/config';
import {
  copyOf,
  evidenceItems,
  isExpectedRefusal,
  refusalNote,
  type EvidenceId,
  type EvidenceItem,
} from '@/lib/app/case-model';
import type { Journey } from '@/lib/app/journey';
import { messageFor } from '@/lib/app/refusals';
import { SealMark } from '../SealMark';
import { useCase } from './case-context';
import { Checks, Fact, TxLine, countsOf } from './parts';
import { ReceiptView } from './ReceiptView';

const short = (value: string, head = 8, tail = 5) =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;

const TITLES: Record<EvidenceId, string> = {
  proof: 'Binding proof',
  bind: 'Key bound',
  register: 'Agent registered',
  payee: 'Seller check',
  payment: 'Payment',
  replay: 'Replay of the receipt',
  revoke: 'Agent revoked',
  refusal: 'Refusal',
};

/** One exhibit card of the dossier: its number, what it is, the step that produced it. It arrives with a stamp. */
export function ExhibitCard({
  item,
  index,
  children,
}: {
  item: EvidenceItem;
  index: number;
  children: ReactNode;
}) {
  return (
    <m.article
      className="xc"
      data-id={item.id}
      aria-label={`Exhibit ${item.exhibit}: ${TITLES[item.id]}`}
      initial={{ opacity: 0, scale: 1.045, y: -6 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ duration: 0.42, delay: Math.min(index, 6) * 0.07, ease: [0.3, 0, 0.2, 1] }}
    >
      <span className="xc__mark xc__mark--tl" aria-hidden="true" />
      <span className="xc__mark xc__mark--tr" aria-hidden="true" />
      <span className="xc__mark xc__mark--bl" aria-hidden="true" />
      <span className="xc__mark xc__mark--br" aria-hidden="true" />
      <header className="xc__head mono">
        <span>EXHIBIT {String(item.exhibit).padStart(2, '0')}</span>
        <span className="xc__step">STEP {copyOf(item.step).letter}</span>
      </header>
      <h3 className="xc__title">{TITLES[item.id]}</h3>
      <div className="xc__body">{children}</div>
    </m.article>
  );
}

/** What each card says, from the journey. Nothing is invented: a card exists only when its evidence does. */
export function CardBody({ id, journey }: { id: EvidenceId; journey: Journey }) {
  switch (id) {
    case 'proof':
      return (
        <>
          <Fact
            label="agent key"
            value={short(journey.agent?.address ?? '', 8, 6)}
            copy={journey.agent?.address}
          />
          <Fact label="public key" value={`${journey.agent?.compressedHex.slice(0, 16) ?? ''}…`} />
          <p className="xc__note">
            Signed by the agent’s key over the owner’s account, the key registry and the chain (CAIP-2
            eip155:84532), and verified in this page before anything was sent.
          </p>
        </>
      );
    case 'bind':
      return (
        <>
          {journey.bind ? <TxLine label="transaction" evidence={journey.bind} /> : null}
          <p className="xc__note">
            The agent’s key is now recorded under your account in the CIS-8 key registry.
          </p>
        </>
      );
    case 'register':
      return (
        <>
          {journey.register ? <TxLine label="transaction" evidence={journey.register} /> : null}
          {journey.tokenId ? (
            <Fact label="agent token" value={journey.tokenId} copy={journey.tokenId} />
          ) : null}
          <p className="xc__note">
            The agent is registered in the CIS-8004 agent registry and carries that key.
          </p>
        </>
      );
    case 'payee': {
      const p = journey.payee;
      if (p === undefined) return null;
      return (
        <>
          <Fact label="pays to" value={short(p.payTo, 8, 6)} copy={p.payTo} />
          <Fact label="amount" value={`${p.amount} units of USDC (0.001)`} />
          {p.accountable ? (
            <>
              <Fact label="owner" value={`${short(p.owner ?? 'unknown', 8, 5)} (Concordium)`} />
              <Fact label="agent" value={p.token ?? 'unknown'} />
              <p className="xc__note xc__note--ok">The address resolves to an active agent with an owner.</p>
            </>
          ) : (
            <p className="xc__note xc__note--refused">
              {p.advertised
                ? `${messageFor(p.reason ?? '').title} ${journey.payeeAccepted ? 'You chose to go on.' : ''}`
                : `The seller does not say who stands behind its address. ${journey.payeeAccepted ? 'You chose to go on.' : ''}`}
            </p>
          )}
        </>
      );
    }
    case 'payment':
      return (
        <>
          {journey.payment?.settlementTx ? (
            <TxLine label="settlement" evidence={{ hash: journey.payment.settlementTx }} chain="base" />
          ) : null}
          {journey.payment?.receiptId ? (
            <Fact
              label="receipt id"
              value={short(journey.payment.receiptId, 12, 6)}
              copy={journey.payment.receiptId}
            />
          ) : null}
          {journey.paymentReceipt ? (
            <ReceiptView
              receipt={journey.paymentReceipt}
              {...(journey.replay
                ? { replay: journey.replay.ok ? ('pass' as const) : ('fail' as const) }
                : {})}
            />
          ) : (
            <p className="xc__note">
              The seller did not return its receipt by id, so there is no card to show. The payment itself
              went through.
              {journey.payment?.settlementTx ? (
                <>
                  {' '}
                  <a href={baseTxUrl(journey.payment.settlementTx)} target="_blank" rel="noopener noreferrer">
                    See it on BaseScan<span className="visually-hidden"> (opens in a new tab)</span>
                  </a>
                  .
                </>
              ) : null}
            </p>
          )}
        </>
      );
    case 'replay':
      return journey.replay ? (
        <>
          <p className="xc__verdict mono" data-ok={journey.replay.ok}>
            {journey.replay.ok ? 'REPLAY PASSED' : 'REPLAY FAILED'}
          </p>
          <p className="xc__note mono">{countsOf(journey.replay.checks)}</p>
          <details className="xc__more">
            <summary className="mono">Every check</summary>
            <Checks
              checks={journey.replay.checks}
              ok={journey.replay.ok}
              relayed={journey.replay.relayed ?? 0}
            />
          </details>
        </>
      ) : null;
    case 'revoke':
      return (
        <>
          {journey.revoke ? <TxLine label="transaction" evidence={journey.revoke} /> : null}
          <p className="xc__note">
            The owner ended the agent. A read of a finalized block now shows it as revoked.
          </p>
        </>
      );
    case 'refusal': {
      const r = journey.refusal;
      if (r === undefined) return null;
      const message = refusalNote(r.reason);
      return (
        <>
          {r.status === 200 ? (
            <p className="xc__note xc__note--refused">
              The seller accepted this payment. The revocation may not have been visible to it yet. No refusal
              is claimed.
            </p>
          ) : (
            <>
              <p className="xc__verdict mono" data-ok={isExpectedRefusal(r.reason) ? 'true' : 'false'}>
                {isExpectedRefusal(r.reason) ? 'REFUSED, AS EXPECTED' : 'REFUSED'} · HTTP {r.status}
              </p>
              <p className="xc__note">
                <strong>{message.title}</strong> {message.next}
              </p>
              <Fact label="reason" value={r.reason ?? 'none given'} />
            </>
          )}
          {journey.refusalReceipt ? (
            <ReceiptView
              receipt={journey.refusalReceipt}
              title="REFUSAL"
              {...(journey.refusalReplay
                ? { replay: journey.refusalReplay.ok ? ('pass' as const) : ('fail' as const) }
                : {})}
            />
          ) : r.status !== 200 ? (
            <p className="xc__note">The seller did not return a receipt for this refusal by id.</p>
          ) : null}
          {journey.refusalReplay ? (
            <details className="xc__more">
              <summary className="mono">
                Replay of the refusal receipt: {journey.refusalReplay.ok ? 'passed' : 'failed'}
              </summary>
              <Checks
                checks={journey.refusalReplay.checks}
                ok={journey.refusalReplay.ok}
                relayed={journey.refusalReplay.relayed ?? 0}
              />
            </details>
          ) : null}
        </>
      );
    }
  }
}

/**
 * The evidence column: a dossier that fills as the case goes. Desktop: a sticky column with its own scroll. Tablet and phone:
 * a collapsible "Evidence (n)" panel under the stage.
 */
export function EvidenceColumn() {
  const { journey } = useCase();
  const items = evidenceItems(journey);
  const [open, setOpen] = useState(false);
  const lastRef = useRef<HTMLLIElement>(null);
  const seen = useRef(0);

  // a card that arrives is scrolled into view inside the column
  useEffect(() => {
    if (items.length > seen.current && seen.current > 0) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      lastRef.current?.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    }
    seen.current = items.length;
  }, [items.length]);

  return (
    <aside className="ev" aria-label="Evidence">
      <button
        type="button"
        className="ev__toggle mono"
        aria-expanded={open}
        aria-controls="ev-body"
        onClick={() => setOpen((v) => !v)}
      >
        <span>EVIDENCE ({items.length})</span>
        <span aria-hidden="true" className="ev__chev" data-open={open} />
      </button>
      <div className="ev__head mono">
        <span>EVIDENCE ROOM</span>
        <span>
          {items.length} {items.length === 1 ? 'exhibit' : 'exhibits'}
        </span>
      </div>
      <div id="ev-body" className="ev__body" hidden={!open}>
        {items.length === 0 ? (
          <div className="ev__empty">
            <SealMark className="ev__seal" size="9rem" mark="var(--graphite)" text="" />
            <p className="ev__empty-title">The dossier is empty.</p>
            <p className="ev__empty-body">
              Each step files its evidence here, with a link you can check yourself. Nothing is filed until it
              exists.
            </p>
          </div>
        ) : (
          <ol className="ev__list">
            {items.map((item, i) => (
              <li key={item.id} ref={i === items.length - 1 ? lastRef : undefined}>
                <ExhibitCard item={item} index={i}>
                  <CardBody id={item.id} journey={journey} />
                </ExhibitCard>
              </li>
            ))}
          </ol>
        )}
      </div>
    </aside>
  );
}
