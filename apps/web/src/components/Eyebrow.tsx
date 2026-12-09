import { Rule } from './Rule';

/** The case-file label above a section: an exhibit letter, a rule that draws itself, and the section's name. */
export function Eyebrow({ tag, label }: { tag: string; label: string }) {
  return (
    <p className="eyebrow">
      <span className="eyebrow__tag">{tag.toUpperCase()}</span>
      <span className="eyebrow__rule" aria-hidden="true">
        <Rule delay={0.15} />
      </span>
      <span>{label}</span>
    </p>
  );
}
