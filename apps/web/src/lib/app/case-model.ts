import { ccdTxUrl } from './config';
import { STEPS, type Journey, type StepId } from './journey';
import { messageFor, reasonKey } from './refusals';

// The case file's pure logic: what state each step is in, which evidence cards exist, and what kind of notice a reason code
// makes. No React and no SDK here: the components render what these functions say, and tests pin them.

export type UiStatus = 'todo' | 'active' | 'done' | 'refused' | 'blocked';
export type NoticeKind = 'info' | 'success' | 'warning' | 'refusal';
export type ActionId = 'switch_network' | 'faucet' | 'recheck_service' | 'open_verifier' | 'start_over';

// ---- copy of each step: one clear sentence of what happens and why, and the longer explanation behind a disclosure ----

export interface StepCopy {
  id: StepId;
  letter: string;
  /** the heading, one entry per masked line */
  lines: readonly string[];
  /** the last words of the heading, set in the serif italic, as the landing does */
  sentence: string;
  detail: string;
  /** what the button says */
  action: string;
}

export const STEP_COPY: readonly StepCopy[] = [
  {
    id: 'connect',
    letter: 'A',
    lines: ['Connect both', 'wallets.'],
    sentence:
      'Your Concordium account is the owner. A MetaMask account is the agent’s key. They never share a key.',
    detail:
      'The owner is your Concordium account, in the Concordium Browser Wallet. The agent key is a MetaMask account on Base Sepolia. No key ever leaves a wallet: this page only asks each wallet to sign.',
    action: 'Connect wallets',
  },
  {
    id: 'agent',
    letter: 'B',
    lines: ['Sign the', 'binding proof.'],
    sentence:
      'The agent’s key signs a proof that names your Concordium account, so only that account can bind it.',
    detail:
      'MetaMask signs two messages with the agent key: one that only reveals its public key, and the binding proof. The proof names your Concordium account, the key registry and the chain (CAIP-2 eip155:84532). This page checks the proof itself before anything is sent.',
    action: 'Sign the binding proof',
  },
  {
    id: 'register',
    letter: 'C',
    lines: ['Bind the key,', 'register the agent.'],
    sentence:
      'Two transactions put the key and the agent on Concordium testnet. Our sponsor pays their fees.',
    detail:
      'The first binds the key to your account in the CIS-8 key registry. The second registers the agent in the CIS-8004 agent registry. For each, your Concordium wallet signs a request, then approves the transaction.',
    action: 'Bind and register',
  },
  {
    id: 'payee',
    letter: 'D',
    lines: ['Check the', 'seller.'],
    sentence:
      'Before paying an address, ask who stands behind it, and check the answer against the registries yourself.',
    detail:
      'The seller says who stands behind its address. This page resolves that claim against the Concordium registries from your browser, so it does not rely on the seller’s word.',
    action: 'Check the seller',
  },
  {
    id: 'pay',
    letter: 'E',
    lines: ['Pay 0.001', 'USDC.'],
    sentence:
      'MetaMask signs a payment for 0.001 USDC. The seller resolves your key to your account, then accepts.',
    detail:
      'The payment is an EIP-3009 authorization (typed data) signed by MetaMask. Our facilitator settles it on Base Sepolia and pays the gas, so you need testnet USDC, not ETH.',
    action: 'Pay 0.001 USDC',
  },
  {
    id: 'replay',
    letter: 'F',
    lines: ['Replay the', 'receipt.'],
    sentence:
      'Make every chain read the receipt recorded again, from a Concordium node, in this browser, and compare.',
    detail:
      'A receipt is a claim: at one finalized block, this key was bound to an active agent with the same owner. A replay re-reads that block and compares the bytes. It needs no trust in the seller.',
    action: 'Replay in this browser',
  },
  {
    id: 'revoke',
    letter: 'G',
    lines: ['Revoke the', 'agent.'],
    sentence: 'As the owner you can end the agent at any time, with one more sponsored transaction.',
    detail:
      'After the revocation finalizes, a payment from the same key should be refused. That is the point of the whole case file.',
    action: 'Revoke the agent',
  },
  {
    id: 'refusal',
    letter: 'H',
    lines: ['Pay again,', 'be refused.'],
    sentence:
      'Pay the same seller with the same key. It should be refused, and the refusal is a receipt too.',
    detail:
      'The seller reads the registries at a finalized block. Once your revocation is visible there, the key no longer resolves to an active agent, and the payment is refused with a reason you can replay.',
    action: 'Try to pay again',
  },
];

export const copyOf = (id: StepId): StepCopy => STEP_COPY.find((s) => s.id === id) ?? STEP_COPY[0]!;

// ---- the state of each step ----

/** Reasons that mean "not yet possible": something outside the visitor's last action has to change first. */
export const BLOCKING_REASONS: ReadonlySet<string> = new Set([
  'concordium_wallet_missing',
  'concordium_wallet_locked',
  'concordium_no_account',
  'concordium_wrong_network',
  'concordium_method_missing',
  'concordium_multisig',
  'metamask_missing',
  'metamask_no_account',
  'metamask_wrong_network',
  'metamask_unauthorized',
  'usdc_short',
  'node_unreachable',
  'base_unreachable',
  'backend_unreachable',
  'backend_timeout',
  'not_configured',
  'budget_exhausted',
]);

export interface StatusFacts {
  /** which steps are done (from `doneSteps`) */
  done: Record<StepId, boolean>;
  /** the reason code of the last error of each step, if any */
  errors: Partial<Record<StepId, string>>;
  busy: StepId | null;
  /** the service behind the app is unreachable or out of budget */
  serviceDown: boolean;
}

/** The steps that talk to the service, and so cannot go on while it is down. The replay reads the chain only. */
const NEEDS_SERVICE: ReadonlySet<StepId> = new Set([
  'agent',
  'register',
  'payee',
  'pay',
  'revoke',
  'refusal',
]);

export function uiStatuses(journey: Journey, facts: StatusFacts): Record<StepId, UiStatus> {
  const first = STEPS.find((s) => !facts.done[s.id])?.id;
  const out = {} as Record<StepId, UiStatus>;
  for (const { id } of STEPS) {
    const reason = facts.errors[id];
    if (facts.done[id]) {
      out[id] = 'done';
    } else if (facts.busy === id) {
      out[id] = 'active';
    } else if (reason !== undefined) {
      out[id] = BLOCKING_REASONS.has(reason) ? 'blocked' : 'refused';
    } else if (id === 'payee' && journey.payee !== undefined) {
      // the seller's claim did not resolve: a finding, and the visitor decides
      out[id] = 'refused';
    } else if (id === first) {
      out[id] = facts.serviceDown && NEEDS_SERVICE.has(id) ? 'blocked' : 'active';
    } else {
      out[id] = 'todo';
    }
  }
  // a finished case, opened again without the wallets: the connection is behind it, not in front of it
  if (facts.done.refusal && refusalOutcome(journey) === 'refused') out.connect = 'done';
  return out;
}

/** The step the stage shows: the first one not done. After the last, the last. */
export function activeStep(done: Record<StepId, boolean>): StepId {
  return STEPS.find((s) => !done[s.id])?.id ?? 'refusal';
}

/** How many of the eight steps are done: the rail's line fills by this, and nothing else. */
export const doneCount = (done: Record<StepId, boolean>): number => STEPS.filter((s) => done[s.id]).length;

/**
 * The refusal this case is built to end in: the key is bound, and the agent behind it was revoked. When the seller says exactly
 * that, the refusal is the success of step H, and is shown as one (a result, not an error). Any other refusal, or an
 * acceptance, is not what the step was after and is shown as it is.
 */
export function isExpectedRefusal(reason: string | null | undefined): boolean {
  return typeof reason === 'string' && reasonKey(reason) === 'key_bound_no_active_agent';
}

/**
 * What the dossier card says about the refusal. Step H of this case is built to end in the expected refusal, and there the card
 * says what happened (the owner revoked the agent in step G), not the general advice for the code ("register an agent, or the
 * agent was revoked"), which stays the message for this code everywhere else. Any other refusal gets its own message.
 */
export function refusalNote(reason: string | null | undefined): { title: string; next: string } {
  return isExpectedRefusal(reason)
    ? {
        title: 'The owner revoked the agent, so no active agent stands behind the key.',
        next: 'That is the refusal you came to see.',
      }
    : messageFor(reason ?? undefined);
}

/**
 * What the rail and the strip show for a step. The last step, when it ended in the refusal it was built to end in, is a seal
 * impression in the verdict colour ("refused, as expected"), not a cross: a cross reads as failed. A refusal for any other
 * reason is a refusal ("Refused", the cross). Every other step shows its status.
 */
export function railMark(
  step: StepId,
  status: UiStatus,
  journey: Journey,
): { status: UiStatus; stamp: boolean } {
  if (step !== 'refusal' || status !== 'done' || refusalOutcome(journey) !== 'refused')
    return { status, stamp: false };
  return isExpectedRefusal(journey.refusal?.reason)
    ? { status: 'done', stamp: true }
    : { status: 'refused', stamp: false };
}

/** What the last payment attempt after the revocation came to. */
export function refusalOutcome(journey: Journey): 'refused' | 'accepted' | 'none' {
  if (journey.refusal === undefined) return 'none';
  return journey.refusal.status === 200 ? 'accepted' : 'refused';
}

// ---- the dossier ----

export type EvidenceId =
  'proof' | 'bind' | 'register' | 'payee' | 'payment' | 'replay' | 'revoke' | 'refusal';

export interface EvidenceItem {
  id: EvidenceId;
  /** the step that produced it */
  step: StepId;
  /** the exhibit number in the dossier, from 1, in the order of the steps */
  exhibit: number;
}

const EVIDENCE_ORDER: readonly { id: EvidenceId; step: StepId; has: (j: Journey) => boolean }[] = [
  { id: 'proof', step: 'agent', has: (j) => j.agent !== undefined && j.proofSignatureHex !== undefined },
  { id: 'bind', step: 'register', has: (j) => j.bind !== undefined },
  { id: 'register', step: 'register', has: (j) => j.register !== undefined },
  { id: 'payee', step: 'payee', has: (j) => j.payee !== undefined },
  { id: 'payment', step: 'pay', has: (j) => j.payment !== undefined },
  { id: 'replay', step: 'replay', has: (j) => j.replay !== undefined },
  { id: 'revoke', step: 'revoke', has: (j) => j.revoke !== undefined },
  { id: 'refusal', step: 'refusal', has: (j) => j.refusal !== undefined },
];

/** The cards of the dossier, in the order of the case, numbered. Only what exists. */
export function evidenceItems(journey: Journey): EvidenceItem[] {
  return EVIDENCE_ORDER.filter((e) => e.has(journey)).map((e, i) => ({
    id: e.id,
    step: e.step,
    exhibit: i + 1,
  }));
}

/** The evidence a step produced, for the review of a finished step. */
export const evidenceOfStep = (journey: Journey, step: StepId): EvidenceItem[] =>
  evidenceItems(journey).filter((e) => e.step === step);

// ---- notices ----

const INFO_REASONS: ReadonlySet<string> = new Set(['user_rejected']);

/**
 * The kind of notice a reason code makes. A decline is information. Something the visitor or the environment has to put right
 * (a wallet, a network, USDC, a connection) is a warning. Everything else is a refusal by the sponsor, the seller or the gate.
 */
export function noticeKind(reason: string): NoticeKind {
  if (INFO_REASONS.has(reason)) return 'info';
  if (BLOCKING_REASONS.has(reason)) return 'warning';
  if (
    reason === 'finalization_timeout' ||
    reason === 'wallet_send_failed' ||
    reason === 'wallet_sign_failed' ||
    reason === 'metamask_request_failed' ||
    reason === 'page_error' ||
    reason === 'transaction_failed_on_chain' ||
    reason === 'receipt_unavailable' ||
    reason === 'replay_failed'
  )
    return 'warning';
  return 'refusal';
}

/** The action a notice offers, when there is one that this page can do. The step's own button is always there to try again. */
export function noticeAction(reason: string): ActionId | null {
  switch (reason) {
    case 'metamask_wrong_network':
      return 'switch_network';
    case 'usdc_short':
      return 'faucet';
    case 'backend_unreachable':
    case 'backend_timeout':
    case 'not_configured':
      return 'recheck_service';
    case 'budget_exhausted':
      return 'open_verifier';
    default:
      return null;
  }
}

export const ACTION_LABEL: Record<ActionId, string> = {
  switch_network: 'Switch MetaMask to Base Sepolia',
  faucet: 'Open Circle’s faucet',
  recheck_service: 'Check again',
  open_verifier: 'Open the verifier',
  start_over: 'Start over',
};

// ---- what a replay came to ----

export interface ReplayVerdict {
  /** pass: every check passed. mismatch: a check found a difference. unreadable: only reads the node did not answer failed. */
  kind: 'pass' | 'mismatch' | 'unreadable';
  failed: number;
  /** failed checks that failed because the node could not be read, which says nothing about the receipt */
  unreadable: number;
}

const UNREADABLE =
  /could not read the node|invoke_failed|failed to fetch|network|deadline exceeded|node did not answer/i;

/**
 * A check that fails because the browser could not reach the public node is not a finding about the receipt (the node
 * sometimes answers without the headers a browser needs). The two are told apart here, by what the check says.
 */
export function replayVerdict(
  checks: readonly { result: string; detail: string }[],
  ok: boolean,
): ReplayVerdict {
  const failed = checks.filter((c) => c.result === 'fail');
  const unreadable = failed.filter((c) => UNREADABLE.test(c.detail)).length;
  if (ok && failed.length === 0) return { kind: 'pass', failed: 0, unreadable: 0 };
  return {
    kind: failed.length > 0 && unreadable === failed.length ? 'unreadable' : 'mismatch',
    failed: failed.length,
    unreadable,
  };
}

// ---- toasts: what happens, said once ----

export const replayToast = (
  what: string,
  replay: { ok: boolean; checks: readonly { result: string; detail: string }[] },
): ToastSpec => {
  const verdict = replayVerdict(replay.checks, replay.ok);
  if (verdict.kind === 'pass')
    return {
      kind: 'success',
      title: `${what} passed`,
      body: `${replay.checks.filter((c) => c.result === 'pass').length} checks passed against a Concordium node.`,
    };
  if (verdict.kind === 'unreadable')
    return {
      kind: 'warning',
      title: `${what} could not read the node`,
      body: `${verdict.unreadable} reads got no answer. That says nothing about the receipt: replay again.`,
    };
  return {
    kind: 'warning',
    title: `${what} found a difference`,
    body: 'At least one check did not match. The checks list says which.',
  };
};

export interface ToastSpec {
  kind: NoticeKind;
  title: string;
  /** one sentence of what this means or what to do next */
  body: string;
  /** an external link the toast offers (an explorer page) */
  link?: { label: string; href: string };
  /** what the toast is about, when it is about one thing (a transaction): the same key is announced once */
  key?: string;
}

const hashShort = (hash: string): string => `${hash.slice(0, 8)}…${hash.slice(-6)}`;

/** The toast a change in the journey makes, or null. `patch` is what was just stored. */
export function toastForPatch(patch: Partial<Journey>): ToastSpec | null {
  if (patch.proofSignatureHex !== undefined)
    return {
      kind: 'success',
      title: 'Binding proof signed',
      body: 'The agent’s key signed it, and this page verified the signature before anything was sent.',
    };
  if (patch.bind !== undefined)
    return {
      kind: 'success',
      title: 'Key bound on Concordium',
      body: `Finalized in transaction ${hashShort(patch.bind.hash)}. Our sponsor paid the fee.`,
    };
  if (patch.register !== undefined)
    return {
      kind: 'success',
      title: 'Agent registered',
      body: `Finalized in transaction ${hashShort(patch.register.hash)}. Our sponsor paid the fee.`,
    };
  if (patch.revoke !== undefined)
    return {
      kind: 'success',
      title: 'Agent revoked',
      body: `Finalized in transaction ${hashShort(patch.revoke.hash)}. Payments from this key should now be refused.`,
    };
  if (patch.payment !== undefined && patch.payment.receiptId !== null)
    return {
      kind: 'success',
      title: 'Payment settled, receipt issued',
      body: `The seller kept receipt ${patch.payment.receiptId.slice(0, 12)}. It is filed in the evidence.`,
    };
  if (patch.replay !== undefined) return replayToast('Replay', patch.replay);
  if (patch.refusal !== undefined)
    return patch.refusal.status === 200
      ? {
          kind: 'warning',
          title: 'The seller accepted the payment',
          body: 'The revocation may not be visible to the seller yet. Wait a minute and try again.',
        }
      : isExpectedRefusal(patch.refusal.reason)
        ? {
            kind: 'success',
            title: 'Refused, as it should be',
            body: 'The seller no longer finds an active agent behind this key. The refusal receipt is filed.',
          }
        : {
            kind: 'refusal',
            title: 'The seller refused the payment',
            body: messageFor(patch.refusal.reason ?? undefined).title,
          };
  if (patch.refusalReplay !== undefined) return replayToast('Refusal replay', patch.refusalReplay);
  return null;
}

/**
 * One step at a time. A second call while one is running does nothing and says so (false); the next one, after it has ended
 * (however it ended), runs. The page's step buttons are disabled while a step runs, but a double press reaches the handler
 * twice before the page has rendered the disabled button.
 */
export function createSingleFlight(): (work: () => Promise<void>) => Promise<boolean> {
  let running = false;
  return async (work) => {
    if (running) return false;
    running = true;
    try {
      await work();
    } finally {
      running = false;
    }
    return true;
  };
}

/**
 * Decides whether a toast is shown. A toast with a key (what it is about, for example "submitted:<transaction hash>") is shown
 * once for the life of the announcer, however many times, and from wherever, it is raised; one without a key always is.
 */
export function createAnnouncer(): (key: string | undefined) => boolean {
  const seen = new Set<string>();
  return (key) => {
    if (key === undefined) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
}

/** The toast for a stage of a sponsored call that the visitor should know happened, or null. */
export function toastForStage(stage: string, detail?: string): ToastSpec | null {
  if (stage !== 'report') return null;
  // the report stage carries the transaction hash: the toast names it and links the explorer
  if (detail !== undefined && /^[0-9a-f]{64}$/.test(detail))
    return {
      kind: 'info',
      title: 'Transaction submitted',
      body: `${hashShort(detail)} is on its way to Concordium. This page waits for it to finalize.`,
      link: { label: 'View on the explorer', href: ccdTxUrl(detail) },
      key: `submitted:${detail}`,
    };
  return {
    kind: 'info',
    title: 'Transaction submitted',
    body: 'The wallet sent it to Concordium. This page waits for it to finalize.',
  };
}

// ---- the phases of a wait ----

/** The phases of a sponsored call, in order, for the waiting panel. `finalize` is split into "in a block" and "finalized". */
export const SPONSORED_PHASES = [
  { id: 'prepare', label: 'Reading the chain' },
  { id: 'sign_request', label: 'You sign the request' },
  { id: 'sponsor_signs', label: 'Sponsor checks and signs' },
  { id: 'wallet_approve', label: 'You approve the transaction' },
  { id: 'report', label: 'Submitted to Concordium' },
  { id: 'in_block', label: 'In a block' },
  { id: 'finalized', label: 'Finalized' },
] as const;

export type SponsoredPhase = (typeof SPONSORED_PHASES)[number]['id'];

/** Which phase a stage of `runSponsoredCall` is in. `detail` is the finalize stage's text ("0", "in a block, 12"). */
export function phaseOf(stage: string, detail?: string): SponsoredPhase {
  switch (stage) {
    case 'prepare':
    case 'dry_run':
    case 'challenge':
      return 'prepare';
    case 'sign_request':
      return 'sign_request';
    case 'sponsor_signs':
      return 'sponsor_signs';
    case 'wallet_approve':
      return 'wallet_approve';
    case 'report':
      return 'report';
    case 'finalize':
      return detail !== undefined && detail.startsWith('in a block') ? 'in_block' : 'report';
    default:
      return 'prepare';
  }
}

/** Seconds as m:ss for the clock of a wait. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
