/** The case-file label above a section: an exhibit letter, a rule, and the section's name. */
export function Eyebrow({ tag, label }: { tag: string; label: string }) {
  return (
    <p className="eyebrow">
      <span className="eyebrow__tag">{tag.toUpperCase()}</span>
      <span className="eyebrow__rule" aria-hidden="true" />
      <span>{label}</span>
    </p>
  );
}
