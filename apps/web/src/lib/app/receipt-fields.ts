// What the receipt card shows, read from any receipt (version 2) the app holds. Strict: a field that is not there is null, never
// invented, so the card never shows something the receipt does not say.

export interface ReceiptFields {
  id: string;
  decision: string;
  reason: string;
  accountable: boolean;
  /** "eip155:84532" and the like. */
  network: string | null;
  asset: string | null;
  amountRaw: string | null;
  amountDisplay: string | null;
  payer: string | null;
  owner: string | null;
  /**
   * What the receipt records of the key's owner, read from decoded.matches (the namespace the binding matched, else the first
   * match that has a key owner). A refusal can still name the owner of a key that no active agent stands behind.
   */
  keyOwner: string | null;
  keyStatus: string | null;
  agentStatus: string | null;
  agentToken: string | null;
  blockHeight: string | null;
  blockTime: string | null;
  settlementTx: string | null;
  recorder: string | null;
  recorderSigned: boolean;
}

const rec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';

function usdc(atomic: string): string {
  const n = BigInt(atomic);
  const whole = n / 1_000_000n;
  const fraction = (n % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${whole}${fraction === '' ? '' : `.${fraction}`}`;
}

export function receiptFields(receipt: unknown): ReceiptFields | null {
  const r = rec(receipt);
  const body = rec(r['body']);
  const id = str(r['id']);
  const verdict = rec(body['verdict']);
  if (id === null || str(verdict['decision']) === null) return null;
  const requirements = rec(rec(body['payment'])['requirements']);
  const selected = rec(rec(body['decoded'])['selected']);
  const block = rec(rec(body['chain'])['block']);
  const asset = str(requirements['asset']);
  const amountRaw = str(requirements['amount']);
  let amountDisplay: string | null = null;
  if (amountRaw !== null && /^[0-9]{1,30}$/.test(amountRaw))
    amountDisplay =
      asset !== null && asset.toLowerCase() === USDC
        ? `${usdc(amountRaw)} USDC`
        : `${amountRaw} (${asset ?? 'unknown asset'}, atomic units)`;
  const reason = str(verdict['reason']) ?? 'unknown';
  const matches = Array.isArray(rec(body['decoded'])['matches'])
    ? (rec(body['decoded'])['matches'] as unknown[]).map(rec)
    : [];
  const matched = str(rec(body['binding'])['matched']);
  const match =
    matches.find((x) => matched !== null && x['namespace'] === matched) ??
    matches.find((x) => str(x['keyOwner']) !== null) ??
    {};
  return {
    id,
    decision: str(verdict['decision']) ?? 'unknown',
    reason,
    accountable: verdict['decision'] === 'accept' && reason === 'accountable',
    network: str(requirements['network']),
    asset,
    amountRaw,
    amountDisplay,
    payer: str(rec(body['payer'])['address']),
    owner: str(selected['keyOwner']) ?? str(selected['owner']),
    keyOwner: str(match['keyOwner']),
    keyStatus: str(match['keyStatus']),
    agentStatus: str(match['agentStatus']),
    agentToken: str(selected['tokenId']),
    blockHeight: str(block['height']),
    blockTime: str(block['slotTime']),
    settlementTx: str(rec(r['settlement'])['transactionHash']),
    recorder: str(rec(body['recorder'])['address']),
    recorderSigned:
      typeof r['recorderSignature'] === 'string' && (r['recorderSignature'] as string).length > 0,
  };
}

/** The text set around the seal on a receipt card: it follows the verdict, so a refusal never says it is bound to an owner. */
export const RING_ACCOUNTABLE = 'ALLEGEDLY · BOUND TO AN OWNER · ON THE RECORD · ';
export const RING_REFUSED = 'ALLEGEDLY · REFUSED · ON THE RECORD · ';
export const ringTextOf = (f: Pick<ReceiptFields, 'accountable'>): string =>
  f.accountable ? RING_ACCOUNTABLE : RING_REFUSED;

const short = (value: string, head: number, tail: number): string =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;

/**
 * What a refusal receipt records about the owner, for the card: the key's owner when the receipt names one, with the status of
 * the key and of the agent as the receipt has them. Null when the receipt names no owner (nothing is invented).
 */
export function keyOwnerLine(
  f: Pick<ReceiptFields, 'accountable' | 'reason' | 'keyOwner' | 'keyStatus' | 'agentStatus'>,
): string | null {
  if (f.accountable || f.keyOwner === null) return null;
  const parts = [short(f.keyOwner, 4, 3)];
  if (f.keyStatus !== null) parts.push(`key ${f.keyStatus.toLowerCase()}`);
  if (f.agentStatus !== null) parts.push(`agent ${f.agentStatus.toLowerCase()}`);
  else if (f.reason === 'key_bound_no_active_agent') parts.push('no active agent');
  return parts.join(', ');
}

/** One plain line, under the verdict, on what a refusal means for the card's reader. Null for an accountable receipt. */
export function verdictMeaning(f: Pick<ReceiptFields, 'accountable' | 'reason' | 'keyOwner'>): string | null {
  if (f.accountable) return null;
  switch (f.reason) {
    case 'key_bound_no_active_agent':
      return f.keyOwner === null
        ? 'The key is bound to an owner, but no active agent stands behind it, so the seller refused the payment.'
        : 'The key is bound to the owner shown, but no active agent stands behind it now, so the seller refused the payment. The owner is on the record; nobody was accountable for this payment.';
    case 'key_not_bound':
      return 'No owner is recorded for this key, so the seller refused the payment.';
    case 'key_revoked':
      return 'The binding of this key to its owner was revoked, so the seller refused the payment.';
    case 'owner_mismatch':
      return 'The key’s owner and the agent’s owner are different accounts, so the seller refused the payment.';
    default:
      return 'The seller refused this payment. The reason is recorded in the verdict above.';
  }
}

export const railName = (network: string | null): string =>
  network === 'eip155:84532' ? 'BASESEPOLIA' : (network ?? 'UNKNOWN').replace(/[^A-Za-z0-9]/g, '');
