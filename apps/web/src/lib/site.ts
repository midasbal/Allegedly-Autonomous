// Constants and copy for the public site. No import from the core packages: the landing page builds on its own.

/**
 * Where the site is served. The one place that names it: the docs' "Copy as Markdown" makes its links absolute with it (a copied
 * page is read elsewhere, where /docs/... would lead nowhere), and the page metadata uses it as the base of its addresses.
 */
export const SITE_URL = 'https://allegedly-autonomous.vercel.app';

/**
 * What is true of mainnet, in one sentence, for every place the site and the docs mention it. Against the code: the network table
 * of the core package holds the mainnet registries (10081 and 10082) and the verifier reads them (`key status --network mainnet`);
 * nothing in the repository sends a mainnet transaction; and `allegedly bind` refuses `--network mainnet` (packages/cli bind.ts).
 */
export const MAINNET_SENTENCE =
  'The app and demo run on Concordium testnet. The verifier can read the registries on mainnet, but this project sends no mainnet transactions, and binding on mainnet is refused.';

export const GITHUB_URL = 'https://github.com/midasbal/Allegedly-Autonomous';
export const REPO_FILE_BASE = `${GITHUB_URL}/blob/main`;

export type NavItem = { label: string; href: string; external?: boolean };

// The header carries the three sections of the page and the button. Docs and GitHub live in the footer.
export const NAV: readonly NavItem[] = [
  { label: 'How it works', href: '/#how' },
  { label: 'Capabilities', href: '/#capabilities' },
  { label: 'Evidence', href: '/#evidence' },
];

export const REPO_TREE_BASE = `${GITHUB_URL}/tree/main`;

export type FooterLink = { label: string; href: string; external?: boolean; network?: 'live' | 'read' };
export type FooterColumn = { title: string; links: readonly FooterLink[] };

/**
 * The footer's link columns. A page that does not exist yet points at the nearest real target: a section anchor of this
 * page, the README, the threat model or a folder of the repository on GitHub (those resolve once the repository is
 * public). Every repository path below is checked by apps/web/test/site-facts.test.ts.
 */
export const FOOTER_COLUMNS: readonly FooterColumn[] = [
  {
    title: 'PRODUCT',
    links: [
      { label: 'Enter app', href: '/app' },
      { label: 'Verify a receipt', href: '/app/verify' },
      { label: 'How it works', href: '/#how' },
      { label: 'Evidence', href: '/#evidence' },
    ],
  },
  {
    title: 'LEARN',
    links: [
      { label: 'Docs', href: '/docs' },
      { label: 'FAQ', href: '/#faq' },
      {
        label: 'What you are trusting',
        href: `${REPO_FILE_BASE}/spec/threat-model.md#1-what-is-being-protected`,
        external: true,
      },
      { label: 'Limits', href: `${REPO_FILE_BASE}/README.md#limits-to-know-about`, external: true },
    ],
  },
  {
    title: 'BUILD',
    links: [
      { label: 'GitHub', href: GITHUB_URL, external: true },
      { label: 'Threat model', href: `${REPO_FILE_BASE}/spec/threat-model.md`, external: true },
      { label: 'Spec and vectors', href: `${REPO_TREE_BASE}/spec`, external: true },
      { label: 'MCP server', href: `${REPO_TREE_BASE}/packages/mcp`, external: true },
      { label: 'CLI', href: `${REPO_TREE_BASE}/packages/cli`, external: true },
    ],
  },
  {
    title: 'NETWORKS',
    links: [
      {
        label: 'Concordium testnet',
        href: `${REPO_FILE_BASE}/evidence/README.md#transactions`,
        external: true,
        network: 'live',
      },
      {
        label: 'Base Sepolia',
        href: `${REPO_FILE_BASE}/evidence/README.md#transactions`,
        external: true,
        network: 'live',
      },
      {
        label: 'Concordium mainnet read only',
        href: `${REPO_FILE_BASE}/README.md#mainnet-read-only`,
        external: true,
        network: 'read',
      },
    ],
  },
];

export const FOOTER_TAGLINE = 'Autonomy, with a paper trail.';
export const FOOTER_SENTENCE =
  "Bind an agent's key to an owner on Concordium, and keep a receipt that anyone can replay.";
export const FOOTER_LEGAL =
  '2026 ALLEGEDLY AUTONOMOUS, MIT LICENCE, TESTNET PROTOTYPE BUILT FOR THE CONCORDIUM TRUSTED AGENTS HACKATHON (DEC 2026), NOT FINANCIAL ADVICE';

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
    a: "No, and it will not pretend to. A stolen key is accepted as the agent until its owner revokes the agent, and the revocation shows on the next read of a finalized block. What you get instead is a paper trail: every accepted payment names an owner, a block and the registries read. A seller that runs the owner's mandate can also limit what it accepts.",
  },
  {
    q: 'So the owner is a verified person?',
    a: 'On testnet, no. The identity provider issues an identity from a form filled with made-up attributes and checks no document, so "identity-backed owner" says nothing about a real person there. An attestation shown to a seller is not a verified human either.',
  },
  {
    q: 'What does "replayable" mean?',
    a: "Anyone can re-read the chain at the receipt's block, recompute the verdict and check the id and the recorder's signature. That shows the receipt agrees with the registries it names. It does not show that those are the right registries, which is a separate argument, and one for you.",
  },
  {
    q: 'Does a receipt prove the payment settled?',
    a: 'No. A receipt says what was resolved at one finalized block, and nothing about money moving. Settlement is added later as an addendum, and a replay with an EVM node can check that the named transaction used the same authorization. Think witness statement, not bank statement.',
  },
  {
    q: 'Can it unmask an owner or freeze funds?',
    a: 'No. This is traceability plus evidence, not enforcement: it cannot unmask the owner, freeze funds or stop a payment by itself. A gate that refuses only keeps its own seller from accepting. Think smoke detector, not fire brigade.',
  },
  {
    q: 'What is stored where?',
    a: 'Keys, agents, mandates and log anchors live on Concordium. Receipts live with the seller that made them, who may publish them once they are settled or expired. If the owner presented an attestation, a published receipt carries its proof and credential id, never the attributes. The receipt store never rotates, so the operator has to archive it.',
  },
  {
    q: 'Which payments can it resolve?',
    a: 'Payments signed by an ordinary EVM key (EIP-3009), and native Concordium payments from an agent with a registered wallet. Permit2 and smart contract wallet signatures are refused as unsupported. It is a short list, and it says so.',
  },
  {
    q: 'Does it run on mainnet?',
    a: `${MAINNET_SENTENCE} Every binding, agent and payment in this repository is on Concordium testnet and Base Sepolia, where the money is as real as the identities.`,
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
