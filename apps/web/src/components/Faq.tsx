import { FAQ, REPO_FILE_BASE } from '@/lib/site';
import { Eyebrow } from './Eyebrow';
import { MaskHeading } from './MaskHeading';
import { Reveal } from './Reveal';
import { Rule } from './Rule';

/** Native <details>: works without script, keyboard and screen reader friendly. Each question arrives in turn. */
export function Faq() {
  return (
    <section id="faq" className="section faq" aria-labelledby="faq-title">
      <Rule className="section__rule" />
      <div className="wrap faq__grid">
        <div className="faq__intro">
          <Eyebrow tag="Exhibit F" label="Questions" />
          <MaskHeading
            id="faq-title"
            className="faq__title display"
            lines={[
              'Questions,',
              <>
                answered <span className="hedge">straight</span>.
              </>,
            ]}
          />
          <Reveal delay={0.3}>
            <p className="faq__sub">
              The limits are part of the answer. They are taken from the{' '}
              <a href={`${REPO_FILE_BASE}/spec/threat-model.md`} target="_blank" rel="noopener noreferrer">
                threat model
                <span className="visually-hidden"> (opens in a new tab)</span>
              </a>
              .
            </p>
          </Reveal>
        </div>

        <div className="faq__list">
          {FAQ.map((item, i) => (
            <Reveal key={item.q} delay={Math.min(i, 3) * 0.06} rise={18}>
              <details className="faq__item">
                <summary className="faq__q">
                  <span className="faq__n mono" aria-hidden="true">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="faq__q-text">{item.q}</span>
                  <span className="faq__icon" aria-hidden="true" />
                </summary>
                <p className="faq__a">{item.a}</p>
              </details>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
