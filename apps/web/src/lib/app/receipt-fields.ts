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
    agentToken: str(selected['tokenId']),
    blockHeight: str(block['height']),
    blockTime: str(block['slotTime']),
    settlementTx: str(rec(r['settlement'])['transactionHash']),
    recorder: str(rec(body['recorder'])['address']),
    recorderSigned:
      typeof r['recorderSignature'] === 'string' && (r['recorderSignature'] as string).length > 0,
  };
}

export const railName = (network: string | null): string =>
  network === 'eip155:84532' ? 'BASESEPOLIA' : (network ?? 'UNKNOWN').replace(/[^A-Za-z0-9]/g, '');
