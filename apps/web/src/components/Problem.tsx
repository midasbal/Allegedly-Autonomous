import { Eyebrow } from './Eyebrow';
import { MaskHeading } from './MaskHeading';
import { PaymentCard } from './PaymentCard';
import { Reveal } from './Reveal';
import { Rule } from './Rule';

export function Problem() {
  return (
    <section id="problem" className="section problem" aria-labelledby="problem-title">
      <Rule className="section__rule" />
      <div className="wrap problem__grid">
        <div className="problem__text">
          <Eyebrow tag="Exhibit A" label="The problem" />
          <MaskHeading
            id="problem-title"
            className="problem__line display"
            lines={[
              'An x402 payment',
              <>
                tells you an <span className="mono">address</span>.
              </>,
              <span key="n" className="problem__muted">
                Not who answers for it.
              </span>,
            ]}
          />
          <Reveal delay={0.25}>
            <p className="problem__caption mono">
              What the payment carries: a payer address, an amount, a signature. What a counterparty needs
              when something goes wrong: an owner it can point to, and a record that can be checked later.
            </p>
          </Reveal>
        </div>

        <Reveal className="problem__exhibit" delay={0.1}>
          <PaymentCard />
        </Reveal>
      </div>
    </section>
  );
}
