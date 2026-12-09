import { BUILT_ON } from '@/lib/site';

/**
 * A slim belt between Evidence and the FAQ: one strip of names running slowly left to right, a hairline above and below.
 * It is not a section (no eyebrow, no exhibit letter). The names are set in our own type, no third-party logo files.
 * It is pure CSS: it pauses on hover and on focus, and with reduced motion it becomes a static wrapped line. The label
 * "No partnership is claimed." is part of the belt and repeats once per loop; the second copy of everything is hidden
 * from assistive technology. Every name is a technology the code uses: Concordium and its CIS-8 and CIS-8004 contracts,
 * x402 payments, Base (Base Sepolia), ERC-8004, and MCP (packages/mcp is our MCP server on the official SDK).
 */
export function BuiltOn() {
  const set = (copy: boolean) => (
    <>
      <li
        className={`belt__item belt__label mono${copy ? ' belt__item--copy' : ''}`}
        aria-hidden={copy || undefined}
      >
        No partnership is claimed.
      </li>
      {BUILT_ON.map((name) => (
        <li
          key={`${name}${copy ? '-again' : ''}`}
          className={`belt__item belt__name display${copy ? ' belt__item--copy' : ''}`}
          aria-hidden={copy || undefined}
        >
          {name}
        </li>
      ))}
    </>
  );

  return (
    <section id="built-on" className="belt" aria-label="Built on" tabIndex={0}>
      <ul className="belt__track">
        {set(false)}
        {set(true)}
      </ul>
    </section>
  );
}
