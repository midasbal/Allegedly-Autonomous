import { Eyebrow } from './Eyebrow';
import { Reveal } from './Reveal';

export function Problem() {
  return (
    <section id="problem" className="section problem" aria-labelledby="problem-title">
      <div className="wrap">
        <Eyebrow tag="Exhibit A" label="The problem" />
        <h2 id="problem-title" className="visually-hidden">
          An x402 payment tells you an address, not who answers for it
        </h2>
        <Reveal>
          <p className="problem__line display" aria-hidden="true">
            An x402 payment tells you an <span className="mono">address</span>.
          </p>
        </Reveal>
        <Reveal delay={0.15}>
          <p className="problem__line display" aria-hidden="true">
            Not who answers for it.
          </p>
        </Reveal>
        <Reveal delay={0.25}>
          <p className="problem__caption mono">
            What the payment carries: a payer address, an amount, a signature. What a counterparty needs when
            something goes wrong: an owner it can point to, and a record that can be checked later.
          </p>
        </Reveal>
      </div>
    </section>
  );
}
