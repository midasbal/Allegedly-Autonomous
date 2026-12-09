import type { Ref } from 'react';
import type { DiagramPart } from '@/lib/site';

/*
 * One diagram for all five steps: the agent key, the owner, the agent, the receipt and the finalized block.
 * `focus` says which parts a step is about. `zoom` is the transform of the inner group: the pinned scene animates it
 * (an eased camera) and the stacked version leaves it at the whole view.
 *
 * Geometry: everything sits on a 40 unit grid. The view is 800 by 520 units starting at y = 80, so the margin is 40
 * units on every side of the content. Step 01's framing is the whole view, which is the identity transform, so the
 * first frame of the pinned section is exactly step 01 (see zoomFor(0)).
 */

export type Zoom = { x: number; y: number; s: number };

export const WHOLE: Zoom = { x: 0, y: 0, s: 1 };

const VIEW_X = 0;
const VIEW_Y = 80;
const VIEW_W = 800;
const VIEW_H = 520;
const CENTER_X = VIEW_X + VIEW_W / 2;
const CENTER_Y = VIEW_Y + VIEW_H / 2;

// where the camera looks (cx, cy in diagram units) and how far in it goes, per step
const TARGETS: readonly { cx: number; cy: number; s: number }[] = [
  { cx: CENTER_X, cy: CENTER_Y, s: 1 },
  { cx: 200, cy: 340, s: 1.12 },
  { cx: 400, cy: 420, s: 1.08 },
  { cx: 520, cy: 260, s: 1.5 },
  { cx: 400, cy: 500, s: 1.08 },
];

export function zoomFor(step: number): Zoom {
  const t = TARGETS[step] ?? TARGETS[0];
  if (!t) return WHOLE;
  return { x: CENTER_X - t.cx * t.s, y: CENTER_Y - t.cy * t.s, s: t.s };
}

export function zoomTransform(z: Zoom): string {
  return `translate(${z.x.toFixed(2)} ${z.y.toFixed(2)}) scale(${z.s.toFixed(3)})`;
}

type NodeSpec = { part: DiagramPart; x: number; y: number; tag: string; title: string; sub: string };

const NODE_W = 240;
const NODE_H = 120;

// centres on the grid: columns 160, 400, 640; rows 180, 340, 500
const NODES: readonly NodeSpec[] = [
  { part: 'key', x: 160, y: 180, tag: 'EXHIBIT 01', title: 'Agent key', sub: 'signs the payment' },
  { part: 'owner', x: 640, y: 180, tag: 'EXHIBIT 02', title: 'Owner', sub: 'Concordium account' },
  { part: 'agent', x: 400, y: 340, tag: 'EXHIBIT 03', title: 'Agent', sub: 'CIS-8004 token' },
  { part: 'receipt', x: 160, y: 500, tag: 'EXHIBIT 04', title: 'Receipt', sub: 'id = SHA-256(body)' },
  { part: 'block', x: 640, y: 500, tag: 'EXHIBIT 05', title: 'Finalized block', sub: 'Concordium' },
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

// orthogonal routes between node edges, all on the grid
const EDGES: readonly EdgeSpec[] = [
  { id: 'bind', d: 'M 280 180 H 520', on: ['bind'], label: 'CIS-8 key registry', lx: 400, ly: 164 },
  {
    id: 'ref',
    d: 'M 240 240 V 340 H 280',
    on: ['bind'],
    label: 'key reference',
    lx: 228,
    ly: 296,
    anchor: 'end',
  },
  {
    id: 'owns',
    d: 'M 560 240 V 340 H 520',
    on: ['bind', 'revoke'],
    label: 'owns',
    lx: 572,
    ly: 262,
    anchor: 'start',
  },
  { id: 'pay', d: 'M 80 240 V 440', on: ['pay'], label: 'x402 payment', lx: 92, ly: 372, anchor: 'start' },
  {
    id: 'read',
    d: 'M 480 400 V 480 H 520',
    on: ['resolve'],
    label: 'read at one block',
    lx: 468,
    ly: 444,
    anchor: 'end',
  },
  { id: 'replay', d: 'M 280 520 H 520', on: ['replay'], label: 'same block, same verdict', lx: 400, ly: 504 },
];

/** registration marks: an L at each corner of a node, just outside it */
function marks(x: number, y: number): string {
  const o = 8;
  const l = 14;
  const x2 = x + NODE_W;
  const y2 = y + NODE_H;
  return [
    `M ${x - o} ${y - o + l} V ${y - o} H ${x - o + l}`,
    `M ${x2 + o - l} ${y - o} H ${x2 + o} V ${y - o + l}`,
    `M ${x2 + o} ${y2 + o - l} V ${y2 + o} H ${x2 + o - l}`,
    `M ${x - o + l} ${y2 + o} H ${x - o} V ${y2 + o - l}`,
  ].join(' ');
}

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
      viewBox={`${VIEW_X} ${VIEW_Y} ${VIEW_W} ${VIEW_H}`}
      role="img"
      aria-label="Diagram: the agent key, the owner, the agent, the receipt and the finalized block, and how they connect."
    >
      <defs>
        <pattern id={`${uid}-grid`} width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M -3 0 H 3 M 0 -3 V 3" className="dg__plus" />
        </pattern>
      </defs>

      <g ref={groupRef} transform={zoomTransform(zoom)}>
        <rect x="-800" y="-600" width="2400" height="2000" fill={`url(#${uid}-grid)`} />

        {EDGES.map((edge) => {
          const active = isOn(edge.on);
          const refused = revoked && edge.id === 'owns';
          return (
            <g key={edge.id} className="dg__edge" data-active={active} data-refused={refused}>
              <path d={edge.d} />
              <text x={edge.lx} y={edge.ly} textAnchor={edge.anchor ?? 'middle'}>
                {edge.label}
              </text>
            </g>
          );
        })}

        {revoked && (
          <g className="dg__revoked">
            <path d="M 548 280 l 24 24 m 0 -24 l -24 24" />
            <text x="560" y="328" textAnchor="start" dx="14">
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
              <rect x={x} y={y} width={NODE_W} height={NODE_H} />
              <path className="dg__marks" d={marks(x, y)} />
              <text className="dg__tag" x={x + 20} y={y + 32}>
                {node.tag}
              </text>
              <text className="dg__title" x={x + 20} y={y + 70}>
                {node.title}
              </text>
              <text className="dg__sub" x={x + 20} y={y + 96}>
                {node.sub}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
