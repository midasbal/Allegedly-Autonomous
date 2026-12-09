// The parts of a receipt card that the docs label, with what each is, where it is in the receipt's JSON, and the value in the real
// receipt shown (the live payment receipt of 9 December). Every explanation is what the receipt format says (the page's Source
// list names the schema); a part that is not in the receipt says so.

export interface ReceiptPart {
  id: string;
  n: number;
  label: string;
  /** where it is in the JSON, or null when it is not in the receipt */
  path: string | null;
  text: string;
}

export const RECEIPT_PARTS: readonly Omit<ReceiptPart, 'n'>[] = [
  {
    id: 'id',
    label: 'Receipt id',
    path: 'id',
    text: 'The SHA-256 of the receipt’s body in its canonical form (RFC 8785). Change one character of the body and the id is different, so the id is what a signature and a replay hold on to.',
  },
  {
    id: 'notice',
    label: 'What it is',
    path: 'body.notice',
    text: 'A receipt says what was resolved, at one block. It says so in its own body, which is hashed: “Resolution receipt. Not proof of payment.”',
  },
  {
    id: 'verdict',
    label: 'The verdict',
    path: 'body.verdict',
    text: 'The decision (accept or refuse) and its reason. A replay derives it again from the recorded registry reads and compares. “accountable” means an active agent with the same owner stands behind the key.',
  },
  {
    id: 'rail',
    label: 'Rail',
    path: 'body.payment.requirements.network',
    text: 'The network the seller asked to be paid on, as a CAIP-2 name: eip155:84532 is Base Sepolia.',
  },
  {
    id: 'amount',
    label: 'Amount',
    path: 'body.payment.requirements.amount',
    text: 'What the seller asked for, in the token’s smallest unit (the asset is next to it in the same object). The card shows it in USDC, which has six decimals.',
  },
  {
    id: 'payer',
    label: 'Payer key',
    path: 'body.payer',
    text: 'The key that signed the payment: its public key and the address it hashes to. The gate recovers it from the signature, so it is not something the payer states.',
  },
  {
    id: 'owner',
    label: 'Owner',
    path: 'body.decoded.selected.keyOwner',
    text: 'The Concordium account that owns the key and the agent behind it, as read from the registries at the block. This is who stands behind the payment.',
  },
  {
    id: 'token',
    label: 'Agent token',
    path: 'body.decoded.selected.tokenId',
    text: 'The agent in the CIS-8004 registry that stands behind the key.',
  },
  {
    id: 'block',
    label: 'Finalized block',
    path: 'body.chain.block',
    text: 'The one finalized Concordium block every registry read was made at, with its hash. A replay reads the same block again.',
  },
  {
    id: 'time',
    label: 'Time (UTC)',
    path: 'body.chain.block.slotTime',
    text: 'The block’s own time, not a clock of the seller’s. Everything that depends on time in a verdict is judged by this.',
  },
  {
    id: 'settlement',
    label: 'Settlement transaction',
    path: 'settlement.transactionHash',
    text: 'The Base Sepolia transaction that settled the payment, added after the fact. It sits outside the hashed body and is not signed, so adding it does not change the id. A replay with an EVM endpoint checks that the token emitted AuthorizationUsed for this payer and nonce.',
  },
  {
    id: 'signature',
    label: 'Recorder signature',
    path: 'recorderSignature',
    text: 'The recorder’s signature, by an Ethereum personal_sign over the text “allegedly-autonomous/receipt/v2:” followed by the id. It says the recorder vouches for this id, not that the payment settled.',
  },
  {
    id: 'replayed',
    label: 'Replayed here',
    path: null,
    text: 'This line is the page’s own: whether a replay in this browser has run and passed. It is not in the receipt, and the card never claims a replay that has not been made.',
  },
  {
    id: 'mrz',
    label: 'The two lines at the foot',
    path: null,
    text: 'Machine-readable lines in the style of a passport, composed by the site from fields of the receipt for the look of the card. They are not part of the receipt.',
  },
];

export const receiptParts = (): ReceiptPart[] => RECEIPT_PARTS.map((p, i) => ({ ...p, n: i + 1 }));

/** The value at a dotted path of the receipt, shortened for display; null when the receipt has nothing there. */
export function valueAt(receipt: unknown, path: string | null): string | null {
  if (path === null) return null;
  let cur: unknown = receipt;
  for (const key of path.split('.')) {
    if (typeof cur !== 'object' || cur === null) return null;
    cur = (cur as Record<string, unknown>)[key];
  }
  if (cur === undefined) return null;
  const text = typeof cur === 'string' ? cur : JSON.stringify(cur);
  return text.length > 190 ? `${text.slice(0, 120)}…${text.slice(-40)}` : text;
}
