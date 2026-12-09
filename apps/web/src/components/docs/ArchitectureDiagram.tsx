'use client';

import { useState } from 'react';
import { ARCH_VIEW, type ArchEdge, type ArchNode, type ArchZone } from '@/lib/docs/diagrams';

// The architecture, drawn from the code. Hover or focus a box or a numbered line and the text under the drawing explains it, and
// the boxes and lines it touches light up. The numbered list under the drawing says the same for everyone, and is what a phone
// reads (the drawing scrolls sideways there).

type Active = { kind: 'node'; id: string } | { kind: 'edge'; id: string } | null;

export function ArchitectureDiagram({
  zones,
  nodes,
  edges,
}: {
  zones: readonly ArchZone[];
  nodes: readonly ArchNode[];
  edges: readonly ArchEdge[];
}) {
  const [active, setActive] = useState<Active>(null);
  const node = active?.kind === 'node' ? nodes.find((n) => n.id === active.id) : undefined;
  const edge = active?.kind === 'edge' ? edges.find((e) => e.id === active.id) : undefined;
  const lit = (n: ArchNode): boolean =>
    node?.id === n.id ||
    (edge?.joins.includes(n.id) ?? false) ||
    (node ? edges.some((e) => e.joins.includes(node.id) && e.joins.includes(n.id)) : false);
  const litEdge = (e: ArchEdge): boolean => edge?.id === e.id || (node ? e.joins.includes(node.id) : false);

  return (
    <div className="dx-arch">
      <div
        className="dx-arch__scroll"
        role="region"
        aria-label="The architecture drawing, scrolls sideways"
        tabIndex={0}
      >
        <svg
          viewBox={`0 0 ${ARCH_VIEW.w} ${ARCH_VIEW.h}`}
          className="dx-arch__svg"
          role="group"
          aria-label="Architecture: the browser and its wallets, the site on Vercel, the public service on Railway, Concordium testnet and Base Sepolia"
        >
          {zones.map((z) => (
            <g key={z.id}>
              <rect x={z.x} y={z.y} width={z.w} height={z.h} className="dx-arch__zone" />
              <text x={z.x + 14} y={z.y + 24} className="dx-arch__zonelabel">
                {z.label}
              </text>
            </g>
          ))}

          {edges.map((e) => (
            <path key={e.id} d={e.d} className="dx-arch__edge" data-lit={litEdge(e)} />
          ))}

          {nodes.map((n) => (
            <g
              key={n.id}
              className="dx-arch__node"
              data-lit={lit(n)}
              tabIndex={0}
              role="button"
              aria-label={`${n.label}, ${n.sub}. ${n.text}`}
              onMouseEnter={() => setActive({ kind: 'node', id: n.id })}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive({ kind: 'node', id: n.id })}
              onBlur={() => setActive(null)}
            >
              <rect x={n.x} y={n.y} width={n.w} height={n.h} />
              <text x={n.x + 14} y={n.y + n.h / 2 - 3} className="dx-arch__label">
                {n.label}
              </text>
              <text x={n.x + 14} y={n.y + n.h / 2 + 17} className="dx-arch__sub">
                {n.sub}
              </text>
            </g>
          ))}

          {edges.map((e) => (
            <g
              key={`b${e.id}`}
              className="dx-arch__badge"
              data-lit={litEdge(e)}
              tabIndex={0}
              role="button"
              aria-label={`Line ${e.n}: ${e.title}. ${e.crosses}`}
              onMouseEnter={() => setActive({ kind: 'edge', id: e.id })}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive({ kind: 'edge', id: e.id })}
              onBlur={() => setActive(null)}
            >
              <circle cx={e.at[0]} cy={e.at[1]} r="13" />
              <text x={e.at[0]} y={e.at[1] + 4.5} textAnchor="middle">
                {e.n}
              </text>
            </g>
          ))}
        </svg>
      </div>

      <div className="dx-arch__panel" aria-live="polite">
        {node ? (
          <>
            <p className="dx-arch__ptag mono">{node.label.toUpperCase()}</p>
            <p>{node.text}</p>
            <p className="dx-arch__ptag mono">LINES</p>
            <ul>
              {edges
                .filter((e) => e.joins.includes(node.id))
                .map((e) => (
                  <li key={e.id}>
                    <strong>
                      {e.n}. {e.title}.
                    </strong>{' '}
                    {e.crosses}
                  </li>
                ))}
            </ul>
          </>
        ) : edge ? (
          <>
            <p className="dx-arch__ptag mono">LINE {edge.n}</p>
            <p>
              <strong>{edge.title}.</strong> {edge.crosses}
            </p>
          </>
        ) : (
          <p className="dx-arch__hint mono">
            Hover or focus a box or a numbered line to see what it is and what crosses it.
          </p>
        )}
      </div>

      <ol className="dx-arch__legend">
        {edges.map((e) => (
          <li key={e.id} value={e.n}>
            <strong>{e.title}.</strong> {e.crosses}
          </li>
        ))}
      </ol>
    </div>
  );
}
