// The visitor's progress through the case file. It is kept in localStorage so that a reload resumes the journey, and it holds only
// public facts: an account address, the agent's address and public key, the binding proof's signature (public by design), the
// transaction hashes, the agent token, the receipts and the replay results. No private key is ever in the browser's reach: the
// keys stay in the two wallets. "Start over" clears all of it.

export const STORAGE_KEY = 'aa-journey-v1';

export interface TxEvidence {
  hash: string;
  block: string | null;
  costMicroCcd: string | null;
}

export interface CheckLine {
  name: string;
  result: 'pass' | 'fail' | 'skip' | 'warn';
  detail: string;
}

export interface ReplayResult {
  receiptId: string;
  ok: boolean;
  checks: CheckLine[];
  /** How many of the replay's reads were answered through this site's relay to the node (absent when none were). */
  relayed?: number;
}

export interface PayeeResult {
  advertised: boolean;
  why: string | null;
  accountable: boolean | null;
  reason: string | null;
  owner: string | null;
  token: string | null;
  payTo: string;
  amount: string;
  network: string;
}

export interface Journey {
  v: 1;
  account?: string;
  agent?: { address: string; uncompressedHex: string; compressedHex: string };
  proofSignatureHex?: string;
  bind?: TxEvidence;
  register?: TxEvidence;
  tokenId?: string;
  payee?: PayeeResult;
  payeeAccepted?: boolean;
  payment?: { receiptId: string | null; settlementTx: string | null };
  paymentReceipt?: unknown;
  replay?: ReplayResult;
  revoke?: TxEvidence;
  refusal?: { status: number; reason: string | null; receiptId: string | null };
  refusalReceipt?: unknown;
  refusalReplay?: ReplayResult;
}

export const emptyJourney = (): Journey => ({ v: 1 });

export type StepId = 'connect' | 'agent' | 'register' | 'payee' | 'pay' | 'replay' | 'revoke' | 'refusal';
export type StepStatus = 'todo' | 'active' | 'done' | 'refused';

export const STEPS: readonly { id: StepId; letter: string; title: string }[] = [
  { id: 'connect', letter: 'a', title: 'Connect both wallets' },
  { id: 'agent', letter: 'b', title: 'Prepare the agent key' },
  { id: 'register', letter: 'c', title: 'Register the agent and bind the key' },
  { id: 'payee', letter: 'd', title: 'Check the seller before paying' },
  { id: 'pay', letter: 'e', title: 'Pay 0.001 USDC' },
  { id: 'replay', letter: 'f', title: 'Replay the receipt' },
  { id: 'revoke', letter: 'g', title: 'Revoke the agent' },
  { id: 'refusal', letter: 'h', title: 'Try to pay again' },
];

/** What is done, from the evidence held. `connected` is the wallets' state, which is not saved. */
export function doneSteps(j: Journey, connected: boolean): Record<StepId, boolean> {
  return {
    connect: connected,
    agent: j.agent !== undefined && j.proofSignatureHex !== undefined,
    register: j.bind !== undefined && j.register !== undefined && j.tokenId !== undefined,
    payee: j.payee !== undefined && (j.payee.accountable === true || j.payeeAccepted === true),
    pay: j.payment?.receiptId != null && j.payment.settlementTx != null,
    replay: j.replay?.ok === true,
    revoke: j.revoke !== undefined,
    refusal: j.refusal !== undefined,
  };
}

export function loadJourney(storage: Pick<Storage, 'getItem'> = localStorage): Journey {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) return emptyJourney();
    const parsed = JSON.parse(raw) as Journey;
    return parsed && parsed.v === 1 ? parsed : emptyJourney();
  } catch {
    return emptyJourney();
  }
}

export function saveJourney(j: Journey, storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(j));
  } catch {
    // storage full or blocked: the journey still works for this visit
  }
}

export function clearJourney(storage: Pick<Storage, 'removeItem'> = localStorage): void {
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // nothing to clear
  }
}
