// The data of the docs' two diagrams. Each is drawn from the code (which file does what is said in the page's Source list), and the
// same data gives the diagram, the list under it and the text description in "Copy as Markdown". Every number is a fact.

import type { DocsFacts } from './facts';
import { fmt } from './facts';

// ---- the lifecycle ----

export interface LifecycleStage {
  key: 'bind' | 'pay' | 'replay' | 'revoke' | 'refuse';
  letter: string;
  title: string;
  who: string;
  does: string;
  proves: string;
  notProve: string;
}

export function lifecycleStages(f: DocsFacts): LifecycleStage[] {
  return [
    {
      key: 'bind',
      letter: 'B',
      title: 'Bind',
      who: 'The owner and the agent’s key',
      does: 'The agent’s key signs a proof that names the owner’s Concordium account. The owner submits it, and the key is recorded under that account in the CIS-8 key registry. An agent is registered in the CIS-8004 agent registry and points at the key. On testnet the sponsor pays the fee.',
      proves:
        'The holder of the key agreed to be bound to this account, and the registries say so at a finalized block.',
      notProve: 'That the owner is a real person: the testnet identity provider checks nothing.',
    },
    {
      key: 'pay',
      letter: 'P',
      title: 'Pay',
      who: 'The agent and the seller’s gate',
      does: `The agent signs an x402 payment of ${f.priceUsdc} USDC on Base Sepolia (an EIP-3009 authorization). The gate recovers the public key from the signature, reads both registries at one finalized Concordium block, accepts only if an active agent with the same owner stands behind the key, and writes a receipt. The facilitator then settles it.`,
      proves: 'At that block, this key resolved to an active agent and to an owner.',
      notProve: 'That the payment settled: a receipt is a resolution, and the settlement is an addendum.',
    },
    {
      key: 'replay',
      letter: 'R',
      title: 'Replay',
      who: 'Anyone',
      does: 'Re-read the same block and recompute the verdict from the recorded bytes. The receipt id is the SHA-256 of its canonical body, and the recorder signed it. A replay makes every chain read again and compares them byte for byte.',
      proves: 'The receipt agrees with the registries it names, without trusting the seller.',
      notProve: 'That those are the right registries.',
    },
    {
      key: 'revoke',
      letter: 'V',
      title: 'Revoke',
      who: 'The owner',
      does: 'The owner revokes the agent in the CIS-8004 registry. A gate sees it on its next read of a finalized block. Until then a stolen key is still accepted as the agent.',
      proves:
        'The registry shows the agent as revoked at a finalized block, and from then on a payment from the key does not resolve.',
      notProve: 'That nothing was paid in the time before the revocation was read.',
    },
    {
      key: 'refuse',
      letter: 'F',
      title: 'Refuse',
      who: 'The seller’s gate',
      does: 'The same key pays again. The gate reads the registries, finds a key bound to an owner and no active agent behind it, refuses with key_bound_no_active_agent, and writes a refusal receipt. It is a receipt too, and anyone can replay it.',
      proves: 'The seller could not resolve this key to an active agent at that block.',
      notProve: 'That the key’s holder did anything wrong.',
    },
  ];
}

export const lifecycleMarkdown = (f: DocsFacts): string =>
  lifecycleStages(f)
    .map((s) => `${s.title} (${s.who}): ${s.does} It proves: ${s.proves} It does not prove: ${s.notProve}`)
    .join(' ');

// ---- the architecture ----

export interface ArchZone {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ArchNode {
  id: string;
  zone: string;
  label: string;
  sub: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
}

export interface ArchEdge {
  id: string;
  n: number;
  /** the SVG path */
  d: string;
  /** where the number badge sits */
  at: readonly [number, number];
  title: string;
  crosses: string;
  /** the nodes this line joins: they light up with it */
  joins: readonly string[];
}

export const ARCH_VIEW = { w: 1120, h: 610 } as const;

export function architecture(f: DocsFacts): { zones: ArchZone[]; nodes: ArchNode[]; edges: ArchEdge[] } {
  const testnet = f.networks.find((n) => n.name === 'testnet');
  const key = testnet?.keyRegistry;
  const agent = testnet?.agentRegistry;
  const port = f.n.nodePort;
  const zones: ArchZone[] = [
    { id: 'browser', label: 'YOUR BROWSER', x: 10, y: 40, w: 220, h: 520 },
    { id: 'vercel', label: 'VERCEL: THIS SITE', x: 290, y: 40, w: 220, h: 520 },
    { id: 'railway', label: 'RAILWAY: THE PUBLIC SERVICE', x: 570, y: 150, w: 260, h: 410 },
    { id: 'concordium', label: 'CONCORDIUM TESTNET', x: 890, y: 40, w: 220, h: 280 },
    { id: 'base', label: 'BASE SEPOLIA', x: 890, y: 400, w: 220, h: 160 },
  ];
  const nodes: ArchNode[] = [
    {
      id: 'wallet',
      zone: 'browser',
      label: 'Concordium wallet',
      sub: 'for Web, on testnet',
      x: 30,
      y: 80,
      w: 180,
      h: 64,
      text: 'Holds the owner’s Concordium account. It signs the sponsor’s request, and it submits the co-signed transaction itself. It has to be on testnet.',
    },
    {
      id: 'app',
      zone: 'browser',
      label: 'The app',
      sub: 'and the verifier',
      x: 30,
      y: 200,
      w: 180,
      h: 90,
      text: 'The pages at /app and /app/verify. They build the transactions, check what the sponsor sends back, read Concordium themselves and replay receipts, all in your browser.',
    },
    {
      id: 'metamask',
      zone: 'browser',
      label: 'MetaMask',
      sub: 'the agent’s key',
      x: 30,
      y: 360,
      w: 180,
      h: 64,
      text: 'Holds the agent’s key. It signs the binding proof (personal_sign) and the payment (EIP-3009 typed data) on Base Sepolia.',
    },
    {
      id: 'pages',
      zone: 'vercel',
      label: 'Pages',
      sub: 'Next.js',
      x: 310,
      y: 80,
      w: 180,
      h: 64,
      text: 'The landing page, the app and these docs, served as pages.',
    },
    {
      id: 'relay',
      zone: 'vercel',
      label: 'Node relay',
      sub: `/api/node-relay:${port}`,
      x: 310,
      y: 190,
      w: 180,
      h: 64,
      text: `Passes the browser’s read-only gRPC-web calls to the public Concordium node when the node’s own answer is blocked. ${f.n.relayMethods} allowed methods, POST only, same-origin only, and a limit of ${f.n.relayBurst} calls in a burst and ${f.n.relayRate} a second for each client (per instance, best effort).`,
    },
    {
      id: 'forwarder',
      zone: 'vercel',
      label: 'Forwarder',
      sub: '/api/aa',
      x: 310,
      y: 290,
      w: 180,
      h: 64,
      text: `The only address the browser calls for the backend. It passes ${f.n.forwardedCalls} named calls to the public service, adds the shared secret and the client’s address, and refuses everything else without contacting the service.`,
    },
    {
      id: 'seller',
      zone: 'railway',
      label: 'Seller and gate',
      sub: `the paid route, ${f.priceUsdc} USDC`,
      x: 590,
      y: 190,
      w: 220,
      h: 70,
      text: 'The paid route /api/ping, the gate that resolves the payer’s key against the registries and writes the receipt, and the endpoint that returns a receipt by its id.',
    },
    {
      id: 'facilitator',
      zone: 'railway',
      label: 'Facilitator',
      sub: 'loopback only',
      x: 590,
      y: 310,
      w: 220,
      h: 64,
      text: 'Listens on 127.0.0.1 only, with a token made when the process starts and held in it. It checks and settles the EIP-3009 payment on Base Sepolia and pays the gas.',
    },
    {
      id: 'sponsor',
      zone: 'railway',
      label: 'Owner sponsor',
      sub: 'fees in CCD, capped',
      x: 590,
      y: 420,
      w: 220,
      h: 64,
      text: 'Checks an owner’s registry transaction against an allow-list and co-signs it as the fee payer, within limits per account, per client and in all, and a budget. When the website reports the transaction, the reserved worst case is replaced by the real fee.',
    },
    {
      id: 'node',
      zone: 'concordium',
      label: 'Public node',
      sub: `gRPC-web, port ${port}`,
      x: 910,
      y: 80,
      w: 180,
      h: 64,
      text: 'The public testnet node. The browser, the relay, the gate and the sponsor all read the chain through it.',
    },
    {
      id: 'registries',
      zone: 'concordium',
      label: 'CIS-8, CIS-8004',
      sub:
        key && agent ? `${key.index},${key.subindex} and ${agent.index},${agent.subindex}` : 'the registries',
      x: 910,
      y: 200,
      w: 180,
      h: 80,
      text: 'The two registry contracts: the key registry (which owner a public key is bound to) and the agent registry (which agent stands behind the key, and whether it is active).',
    },
    {
      id: 'usdc',
      zone: 'base',
      label: 'USDC',
      sub: 'on Base Sepolia',
      x: 910,
      y: 450,
      w: 180,
      h: 64,
      text: 'The token the payment moves, by the authorization the agent’s key signed. The facilitator submits it.',
    },
  ];
  const edges: ArchEdge[] = [
    {
      id: 'e1',
      n: 1,
      d: 'M60 200 V144',
      at: [60, 172],
      title: 'Sign and submit',
      crosses:
        'The sponsor’s request to sign, and the co-signed transaction, which the wallet submits itself.',
      joins: ['app', 'wallet'],
    },
    {
      id: 'e2',
      n: 2,
      d: 'M60 290 V360',
      at: [60, 325],
      title: 'Sign the key’s part',
      crosses: 'A personal_sign request for the binding proof, and a typed-data request for the payment.',
      joins: ['app', 'metamask'],
    },
    {
      id: 'e3',
      n: 3,
      d: 'M200 200 V24 H1000 V80',
      at: [600, 24],
      title: 'Direct reads',
      crosses:
        'Read-only gRPC-web calls: the finalized block, registry state, accounts, a transaction’s status, and every read of a replay. The browser tries the public node first.',
      joins: ['app', 'node'],
    },
    {
      id: 'e4',
      n: 4,
      d: 'M210 222 H250 V222 H310 M490 222 H530 V100 H910',
      at: [530, 160],
      title: 'Reads through the relay',
      crosses:
        'The same read-only calls, only when a direct read fails the way a browser says it does. The page pins the testnet genesis hash, so the relay cannot make it read another chain.',
      joins: ['app', 'relay', 'node'],
    },
    {
      id: 'e5',
      n: 5,
      d: 'M210 268 H250 V322 H310 M490 322 H570',
      at: [530, 322],
      title: 'Calls to the service',
      crosses:
        'The sponsor’s info, challenge, transaction and report calls, the paid call and receipts by id, as JSON. The forwarder adds the shared secret and the client’s address.',
      joins: ['app', 'forwarder', 'sponsor', 'seller'],
    },
    {
      id: 'e6',
      n: 6,
      d: 'M810 225 H850 V112 H910',
      at: [850, 170],
      title: 'The service reads the chain',
      crosses:
        'The gate reads both registries at one finalized block for each payment. The sponsor reads blocks, accounts and the status of a transaction.',
      joins: ['seller', 'sponsor', 'node'],
    },
    {
      id: 'e7',
      n: 7,
      d: 'M810 342 H860 V482 H910',
      at: [860, 410],
      title: 'Settlement',
      crosses: 'The payment authorization, submitted to the USDC token. The facilitator pays the gas.',
      joins: ['facilitator', 'usdc'],
    },
    {
      id: 'e8',
      n: 8,
      d: 'M700 260 V310',
      at: [700, 285],
      title: 'Verify and settle',
      crosses:
        'The seller asks the facilitator to verify and to settle, on loopback, with the process’s own token.',
      joins: ['seller', 'facilitator'],
    },
    {
      id: 'e9',
      n: 9,
      d: 'M1000 144 V200',
      at: [1000, 172],
      title: 'Contract calls',
      crosses:
        'The node answers contract reads (ownerOfKey, agentByExternalReference and the others a receipt records) for the registries.',
      joins: ['node', 'registries'],
    },
  ];
  return { zones, nodes, edges };
}

export function architectureMarkdown(f: DocsFacts): string {
  const { zones, nodes, edges } = architecture(f);
  const lines = zones.map((z) => {
    const inside = nodes.filter((n) => n.zone === z.id).map((n) => n.label);
    return `${z.label.toLowerCase()}: ${inside.join(', ')}.`;
  });
  const flows = edges.map((e) => `${e.n}. ${e.title}: ${e.crosses}`);
  return `Five regions. ${lines.join(' ')} The lines: ${flows.join(' ')}`;
}

export { fmt };
