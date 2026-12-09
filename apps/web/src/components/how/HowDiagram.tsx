import type { Ref } from 'react';
import type { DiagramPart } from '@/lib/site';

/*
 * One diagram for all five steps: the agent key, the owner, the agent, the receipt and the finalized block.
 * `focus` says which parts a step is about. `zoom` is the transform of the inner group; the pinned scene animates it
 * and the stacked version leaves it at the whole view.
 */

export type Zoom = { x: number; y: number; s: number };

export const WHOLE: Zoom = { x: 0, y: 0, s: 1 };

// the centre of each step's view, and how far to go in (the viewBox is 800 by 600)
const VIEW_W = 800;
const VIEW_H = 600;
const TARGETS: readonly { cx: number; cy: number; s: number }[] = [
  { cx: 400, cy: 215, s: 1.08 },
  { cx: 200, cy: 310, s: 1.3 },
  { cx: 400, cy: 385, s: 1.08 },
  { cx: 515, cy: 225, s: 1.45 },
  { cx: 400, cy: 470, s: 1.08 },
];

export function zoomFor(step: number): Zoom {
  const t = TARGETS[step] ?? TARGETS[0];
  if (!t) return WHOLE;
  return { x: VIEW_W / 2 - t.cx * t.s, y: VIEW_H / 2 - t.cy * t.s, s: t.s };
}

export function zoomTransform(z: Zoom): string {
  return `translate(${z.x.toFixed(2)} ${z.y.toFixed(2)}) scale(${z.s.toFixed(3)})`;
}

type NodeSpec = { part: DiagramPart; x: number; y: number; tag: string; title: string; sub: string };

const NODE_W = 230;
const NODE_H = 96;

const NODES: readonly NodeSpec[] = [
  { part: 'key', x: 170, y: 150, tag: 'EXHIBIT 01', title: 'Agent key', sub: 'signs the payment' },
  { part: 'owner', x: 630, y: 150, tag: 'EXHIBIT 02', title: 'Owner', sub: 'Concordium account' },
  { part: 'agent', x: 400, y: 300, tag: 'EXHIBIT 03', title: 'Agent', sub: 'CIS-8004 token' },
  { part: 'receipt', x: 170, y: 470, tag: 'EXHIBIT 04', title: 'Receipt', sub: 'id = SHA-256(body)' },
  { part: 'block', x: 630, y: 470, tag: 'EXHIBIT 05', title: 'Finalized block', sub: 'Concordium' },
];

type EdgeSpec = {
  id: string;
  d: string;
  on: readonly DiagramPart[];
  label: string;
  lx: number;
  ly: number;
  anchor?: 'start' | 'middle' | 'end';
};

const EDGES: readonly EdgeSpec[] = [
  { id: 'bind', d: 'M 285 150 H 515', on: ['bind'], label: 'CIS-8 key registry', lx: 400, ly: 130 },
  {
    id: 'ref',
    d: 'M 215 198 L 318 262',
    on: ['bind'],
    label: 'key reference',
    lx: 205,
    ly: 244,
    anchor: 'end',
  },
  {
    id: 'owns',
    d: 'M 585 198 L 482 262',
    on: ['bind', 'revoke'],
    label: 'owns',
    lx: 598,
    ly: 244,
    anchor: 'start',
  },
  { id: 'pay', d: 'M 170 198 V 422', on: ['pay'], label: 'x402 payment', lx: 156, ly: 314, anchor: 'end' },
  {
    id: 'read',
    d: 'M 482 338 L 585 422',
    on: ['resolve'],
    label: 'read at one block',
    lx: 566,
    ly: 372,
    anchor: 'start',
  },
  { id: 'replay', d: 'M 285 470 H 515', on: ['replay'], label: 'same block, same verdict', lx: 400, ly: 452 },
];

type Props = {
  focus: readonly DiagramPart[];
  zoom?: Zoom;
  groupRef?: Ref<SVGGElement>;
  /** a unique prefix for the ids inside the svg, since the diagram appears more than once on the page */
  uid: string;
  className?: string;
};

export function HowDiagram({ focus, zoom = WHOLE, groupRef, uid, className }: Props) {
  const isOn = (parts: readonly DiagramPart[]) => parts.some((p) => focus.includes(p));
  const revoked = focus.includes('revoke');

  return (
    <svg
      className={`dg${className ? ` ${className}` : ''}`}
      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
      role="img"
      aria-label="Diagram: the agent key, the owner, the agent, the receipt and the finalized block, and how they connect."
    >
      <defs>
        <pattern id={`${uid}-dots`} width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="10" cy="10" r="1" className="dg__grid" />
        </pattern>
      </defs>

      <g ref={groupRef} transform={zoomTransform(zoom)}>
        <rect x="-600" y="-500" width="2000" height="1600" fill={`url(#${uid}-dots)`} />

        {EDGES.map((edge) => {
          const active = isOn(edge.on);
          const red = revoked && edge.id === 'owns';
          return (
            <g key={edge.id} className="dg__edge" data-active={active} data-red={red}>
              <path d={edge.d} />
              <text x={edge.lx} y={edge.ly} textAnchor={edge.anchor ?? 'middle'}>
                {edge.label}
              </text>
            </g>
          );
        })}

        {revoked && (
          <g className="dg__revoked">
            <path d="M 522 218 l 22 22 m 0 -22 l -22 22" />
            <text x="533" y="270" textAnchor="middle">
              REVOKED
            </text>
          </g>
        )}

        {NODES.map((node) => {
          const active = focus.includes(node.part);
          const x = node.x - NODE_W / 2;
          const y = node.y - NODE_H / 2;
          return (
            <g key={node.part} className="dg__node" data-active={active}>
              <rect x={x} y={y} width={NODE_W} height={NODE_H} rx="2" />
              <path className="dg__tick" d={`M ${x} ${y} h 22`} />
              <text className="dg__tag" x={x + 16} y={y + 26}>
                {node.tag}
              </text>
              <text className="dg__title" x={x + 16} y={y + 55}>
                {node.title}
              </text>
              <text className="dg__sub" x={x + 16} y={y + 78}>
                {node.sub}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
