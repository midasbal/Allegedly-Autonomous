// Constants and copy for the public site. No import from the core packages: the landing page builds on its own.

export const GITHUB_URL = 'https://github.com/midasbal/Allegedly-Autonomous';
export const REPO_FILE_BASE = `${GITHUB_URL}/blob/main`;

export type NavItem = { label: string; href: string; external?: boolean };

export const NAV: readonly NavItem[] = [
  { label: 'How it works', href: '/#how' },
  { label: 'Capabilities', href: '/#capabilities' },
  { label: 'Evidence', href: '/#evidence' },
  { label: 'Docs', href: '/docs' },
  { label: 'GitHub', href: GITHUB_URL, external: true },
];

export const ENTER_APP_HREF = '/app';
export const DOCS_HREF = '/docs';

export type Step = {
  n: string;
  title: string;
  body: string;
  /** the parts of the diagram this step is about */
  focus: readonly DiagramPart[];
};

export type DiagramPart =
  'key' | 'owner' | 'agent' | 'receipt' | 'block' | 'bind' | 'pay' | 'resolve' | 'revoke' | 'replay';

export const STEPS: readonly Step[] = [
  {
    n: '01',
    title: 'Bind',
    body: "The agent's key signs a proof that names the owner's Concordium account. Only that account can submit it. The key is recorded in the CIS-8 key registry with its owner, and the agent is registered in the CIS-8004 agent registry.",
    focus: ['key', 'owner', 'agent', 'bind'],
  },
  {
    n: '02',
    title: 'Pay',
    body: 'The agent signs an x402 payment with that key: an EIP-3009 authorization, for example USDC on Base. The payment carries an address and a signature. It says nothing about who stands behind them.',
    focus: ['key', 'receipt', 'pay'],
  },
  {
    n: '03',
    title: 'Resolve',
    body: "The seller's gate recovers the public key from the signature and reads both registries at one finalized Concordium block. It accepts only if an Active agent with the same owner stands behind the key, and it records the result as a receipt.",
    focus: ['agent', 'block', 'receipt', 'resolve'],
  },
  {
    n: '04',
    title: 'Revoke',
    body: 'The owner can revoke the agent. The gate sees it on its next read of a finalized block and refuses. Until then a stolen key is accepted as the agent. This is a limit of the design, and the threat model says so.',
    focus: ['owner', 'agent', 'revoke'],
  },
  {
    n: '05',
    title: 'Replay',
    body: 'Anyone can re-read the same block and recompute the verdict from the recorded bytes. The receipt id is the SHA-256 of its canonical body (RFC 8785), and the recorder signs it. A replay checks the receipt against the registries it names.',
    focus: ['receipt', 'block', 'replay'],
  },
];

export type Capability = { title: string; body: string; tag: string };

// Every claim below is taken from README.md and spec/threat-model.md.
export const CAPABILITIES: readonly Capability[] = [
  {
    title: 'Cross-chain key binding',
    body: 'An EVM key signs a proof that names a Concordium account, and that account submits it. The key is then recorded under its owner in CIS-8.',
    tag: 'CIS-8 / bind',
  },
  {
    title: 'Verdicts at a finalized block',
    body: 'Every verdict is read from one finalized Concordium block, and the receipt names that block.',
    tag: 'finalized',
  },
  {
    title: 'Replayable receipts',
    body: 'A receipt id is the SHA-256 of its canonical body. A replay recomputes the verdict, and a separate Python verifier checks the ids and the decision rule.',
    tag: 'RFC 8785',
  },
  {
    title: 'Owner mandates',
    body: 'An owner can write limits into its agent. A gate that runs the mandate refuses payments outside them. They do not limit what the key can sign.',
    tag: 'mandate',
  },
  {
    title: 'Native Concordium rail, sponsored fees',
    body: 'Payments can settle on Concordium in CCD or a protocol-level token. The facilitator sponsors the fee, so the sender pays only the amount.',
    tag: 'ccd:testnet',
  },
  {
    title: 'Dispute bundles and anchored logs',
    body: 'A seller keeps a hash-chained receipt log and anchors its head on Concordium. A bundle hands one relationship to a third party as a single file.',
    tag: 'bundle / log',
  },
  {
    title: 'ERC-8004 two-way link',
    body: 'Checks that a CIS-8004 agent and an ERC-8004 agent on Base Sepolia point at each other and share a key, in both directions.',
    tag: 'ERC-8004',
  },
  {
    title: 'An MCP server for agents',
    body: 'Six read-only tools to resolve a payment, replay a receipt and check a key, a payee, a card or a bundle. It holds no key and sends no transaction.',
    tag: 'MCP / 6 tools',
  },
];

export type FaqItem = { q: string; a: string };

// Answers follow spec/threat-model.md, section 5 "Honest limits", and README.md.
export const FAQ: readonly FaqItem[] = [
  {
    q: 'Can it stop a stolen key?',
    a: "No. A stolen key is accepted as the agent until its owner revokes the agent, and the revocation shows on the next read of a finalized block. What it gives you instead is a record: every accepted payment names the owner, the block and the registries read. A seller can also run the owner's mandate to limit what it accepts.",
  },
  {
    q: 'Is the owner verified as a person?',
    a: 'Not on testnet. The testnet identity provider issues an identity from a form filled with made-up attributes and checks no document, so "identity-backed owner" says nothing about a real person there. An attestation presented to a seller is not a verified human either.',
  },
  {
    q: 'What does "replayable" mean?',
    a: 'A receipt records every chain read behind its verdict. A replay re-reads the chain at the same block, recomputes the verdict and checks the id and the recorder signature. It shows that the receipt is consistent with the registries it names. It does not show that those are the right registries.',
  },
  {
    q: 'Does a receipt prove the payment settled?',
    a: 'No. A receipt records what was resolved at one finalized block. Settlement is recorded as an addendum, and a replay with an EVM node can check it against the chain.',
  },
  {
    q: 'Can it unmask an owner or freeze funds?',
    a: 'No. This is traceability plus evidence, not enforcement. It cannot unmask the owner, freeze funds or stop a payment by itself. A gate that refuses stops its own seller from accepting, nothing more.',
  },
  {
    q: 'What is stored where?',
    a: 'Keys, agents, mandates and log anchors are on Concordium. Receipts are kept by the seller that made them, and the seller may publish them once they are settled or expired. If the owner presented an attestation, a published receipt carries its proof and credential id, not the attributes. The receipt store never rotates.',
  },
  {
    q: 'Which payments can it resolve?',
    a: 'Payments signed by an ordinary EVM key (EIP-3009), and native Concordium payments from an agent that has a registered wallet. Permit2 and smart contract wallet signatures are refused as unsupported.',
  },
  {
    q: 'Does it run on mainnet?',
    a: 'It reads mainnet and writes nothing there. Bindings, agents and payments in this repository are on Concordium testnet and Base Sepolia.',
  },
];

export const BUILT_ON: readonly string[] = [
  'Concordium',
  'CIS-8',
  'CIS-8004',
  'x402',
  'Base',
  'ERC-8004',
  'MCP',
];

export type ExhibitTag = { n: string; label: string };

export const EXHIBIT_TAGS: readonly ExhibitTag[] = [
  { n: '01', label: 'KEY' },
  { n: '02', label: 'OWNER' },
  { n: '03', label: 'AGENT' },
  { n: '04', label: 'PAYMENT' },
  { n: '05', label: 'VERDICT' },
  { n: '06', label: 'RECEIPT' },
  { n: '07', label: 'BLOCK' },
  { n: '08', label: 'REPLAY' },
];
