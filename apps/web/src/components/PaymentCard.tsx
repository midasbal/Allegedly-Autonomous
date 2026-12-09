'use client';

import { useInView } from 'motion/react';
import { useRef } from 'react';
import { PAYMENT } from '@/lib/facts';

const short = (value: string, head = 6, tail = 4) => `${value.slice(0, head)}…${value.slice(-tail)}`;

const ROWS: readonly { k: string; v: string }[] = [
  { k: 'scheme', v: PAYMENT.scheme },
  { k: 'network', v: PAYMENT.network },
  { k: 'asset', v: short(PAYMENT.asset) },
  { k: 'amount', v: PAYMENT.amount },
  { k: 'payTo', v: short(PAYMENT.payTo) },
  { k: 'from', v: short(PAYMENT.from) },
  { k: 'signature', v: `${PAYMENT.signatureHead}…${PAYMENT.signatureTail}` },
];

/**
 * An x402 payment as it actually arrives: the fields it carries, and the one it does not. When it scrolls into view
 * the fields are written in one after another, the owner reads "unknown" behind a redaction bar, and an UNATTRIBUTED
 * stamp lands. The values are from a real payment (see lib/facts.ts). All text is in the page from the start; the
 * animation only reveals it (without script or with reduced motion, see base.css and the layout, it is all shown).
 */
export function PaymentCard() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: '0px 0px -18% 0px' });

  return (
    <div
      ref={ref}
      className="pay"
      data-inview={inView}
      role="group"
      aria-label="An x402 payment as it arrives"
    >
      <header className="pay__head mono">
        <span>x402 PAYMENT</span>
        <span>AS RECEIVED</span>
      </header>

      <dl className="pay__rows mono">
        {ROWS.map((row, i) => (
          <div
            key={row.k}
            className="pay__row"
            style={{ ['--i' as string]: i, ['--ch' as string]: row.v.length }}
          >
            <dt>{row.k}</dt>
            <dd>
              <span className="pay__type">{row.v}</span>
            </dd>
          </div>
        ))}
        <div
          className="pay__row pay__row--owner"
          style={{ ['--i' as string]: ROWS.length, ['--ch' as string]: 7 }}
        >
          <dt>owner</dt>
          <dd>
            <span className="pay__owner">
              <span className="pay__type pay__unknown">unknown</span>
              <span className="pay__redact" aria-hidden="true" />
            </span>
          </dd>
        </div>
      </dl>

      <p className="pay__caption mono">The payload names an address. No field names who answers for it.</p>

      <p className="pay__stamp mono" role="img" aria-label="Unattributed">
        UNATTRIBUTED
      </p>
    </div>
  );
}
