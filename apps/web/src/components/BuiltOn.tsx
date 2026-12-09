import { BUILT_ON } from '@/lib/site';
import { Eyebrow } from './Eyebrow';
import { Rule } from './Rule';

/**
 * A slow strip of names, set in our own type (no third-party logo files). It is pure CSS: it pauses on hover, and with
 * reduced motion it becomes a wrapped list. The second copy of the names is hidden from assistive technology. The
 * separators take the accent colour. Every name is a technology the code uses: Concordium and its CIS-8 and CIS-8004
 * contracts, x402 payments, Base (Base Sepolia), ERC-8004, and MCP (packages/mcp is our MCP server on the official SDK).
 */
export function BuiltOn() {
  return (
    <section id="built-on" className="section builton" aria-labelledby="builton-title">
      <Rule className="section__rule" />
      <div className="wrap">
        <Eyebrow tag="Exhibit E" label="Built on" />
        <h2 id="builton-title" className="visually-hidden">
          Built on
        </h2>
      </div>

      <div className="marquee">
        <ul className="marquee__track">
          {BUILT_ON.map((name) => (
            <li key={name} className="marquee__item display">
              {name}
            </li>
          ))}
          {BUILT_ON.map((name) => (
            <li
              key={`${name}-again`}
              className="marquee__item marquee__item--copy display"
              aria-hidden="true"
            >
              {name}
            </li>
          ))}
        </ul>
      </div>

      <div className="wrap">
        <p className="builton__note mono">
          These are the networks and standards it builds on. No partnership is claimed.
        </p>
      </div>
    </section>
  );
}
