import {
  DEFAULT_POLICY,
  TESTNET_REGISTRY,
  evaluateCcdPayment,
  evaluatePayment,
  finalizeReceiptV2,
  isCcdRequirements,
  parseAcceptNamespaces,
  parseAttestationRequirement,
  parseRequirements,
  selectedOwner,
  resolveV2,
  type Admission,
  type AnyReceipt,
  type BlockInfo,
  type ChainReader,
  type Pin,
  type Policy,
  type RateLimitDetail,
  type ReceiptBodyV2,
  type ReceiptV2,
  type Recorder,
  type RegistryAddresses,
  type Settlement,
  type TrustedModules,
  type VerdictV2,
  type X402Requirements,
} from '@allegedly-autonomous/core';
import { ConcurrencyLimiter, KeyedTokenBuckets, type BucketOptions, type Take } from './limits.js';
import type { PinBook } from './pins.js';
import { currentScope } from './scope.js';
import type { ReceiptStore } from './store.js';

/** The response header that carries the id of the receipt the gate made for a request. */
export const RECEIPT_HEADER = 'X-Allegedly-Receipt';

/** What the x402 hooks hand over. Typed loosely on purpose: the gate treats all of it as untrusted input. */
export interface PaymentHookContext {
  paymentPayload: unknown;
  requirements: unknown;
}
export interface SettleResultHookContext extends PaymentHookContext {
  result: unknown;
}

export type HookAbort = { abort: true; reason: string; message: string };

/** One structured event. Values are plain strings, numbers and booleans, and never include keys or payment data. */
export interface GateEvent {
  event: 'verify' | 'settle' | 'settled' | 'throttled' | 'unavailable';
  ms?: number;
  decision?: 'accept' | 'refuse';
  reason?: string;
  detail?: string;
  receiptId?: string;
  mode?: 'reused' | 'reread';
  payer?: string;
  blockHeight?: string;
  transaction?: string;
  /**
   * On an accepted native payment: the agent's registered wallet is its owner's own account, so the payment identifies the
   * owner, not a separate agent wallet. A weak attribution, flagged for the operator.
   */
  weakAttribution?: boolean;
}

export interface GateLimits {
  /** Payment-bearing requests per client. */
  client: BucketOptions;
  /** Payments per recovered payer key. */
  payer: BucketOptions;
  /** How many throttle refusals per payer get a receipt. The rest are turned away without one. */
  throttleReceipt: BucketOptions;
  /** How many refusals per client that need no chain read (bad pre-checks, bad signatures) get a receipt. */
  cheapRefusalReceipt: BucketOptions;
  /** The most resolutions reading the chain at once. Over the cap, a payment is refused, never queued. */
  maxConcurrentResolves: number;
}

export const DEFAULT_LIMITS: GateLimits = {
  client: { capacity: 20, refillPerSecond: 0.5, maxKeys: 10_000 },
  payer: { capacity: 10, refillPerSecond: 0.2, maxKeys: 10_000 },
  throttleReceipt: { capacity: 1, refillPerSecond: 1 / 60, maxKeys: 10_000 },
  cheapRefusalReceipt: { capacity: 5, refillPerSecond: 1 / 10, maxKeys: 10_000 },
  maxConcurrentResolves: 4,
};

export interface TofuOptions {
  book: PinBook;
  /** What to pin on first sight. `owner` survives the owner re-registering an agent. Default `owner`. */
  pin?: 'owner' | 'owner+token';
}

export interface GateOptions {
  reader: ChainReader;
  /** Signs every receipt the gate makes, accept or refuse. */
  recorder: Recorder;
  /**
   * The EVM namespaces the recorder key is bound under in the key registry. It goes into every receipt (`recorder.namespaces`),
   * so a replay resolves the recorder there whatever the rail of the payment: a native payment's own namespace is
   * `ccd-account`, where a secp256k1 key is never bound. Without it a receipt does not say, and a replay falls back to the
   * payment's own EVM namespaces.
   */
  recorderNamespaces?: readonly string[];
  store: ReceiptStore;
  /** The seller's policy. Default: the testnet default, Base Sepolia only. */
  policy?: Policy;
  registry?: RegistryAddresses;
  /**
   * The modules trusted to run the registries. Default: the set configured for the network the reader reports. With
   * policy.modules "refuse" (the default), a registry that runs any other module refuses the payment before any
   * registry is read and before any facilitator call.
   */
  trustedModules?: TrustedModules;
  /**
   * Where uploaded owner attestations are kept, by hash. A payment names its presentation by hash and the gate finds it
   * here. Needed only with policy.attestation: without it no payment has an attestation.
   */
  attestations?: { get(sha256: string): Promise<unknown | null> };
  /** Fixed pins by payer, keyed by EVM address. A static pin wins over trust on first use. */
  staticPins?: Record<string, Pin>;
  tofu?: TofuOptions;
  limits?: Partial<GateLimits>;
  /** Milliseconds since the epoch. Injected so tests can control time. Default Date.now. */
  now?: () => number;
  log?: (event: GateEvent) => void;
  /** How long a verified payment waits for its settle step, in seconds. Default 900. */
  pendingTtlSeconds?: number;
  /** The most verified payments kept waiting for their settle step. When full, new payments wait. Default 10000. */
  maxPending?: number;
}

interface Pending {
  verify: ReceiptV2;
  requirements: X402Requirements;
  policy: Policy;
  priorToken: string | undefined;
  payer: string;
  expiresAtMs: number;
  /** The receipt that stands for this payment after the settle step. */
  final: ReceiptV2 | undefined;
}

const MAX_PENDING = 10_000;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
/** A Concordium transaction hash: 64 lowercase hex characters, with no prefix. */
const CCD_TX_HASH = /^[0-9a-f]{64}$/;
const NETWORK = /^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const abort = (reason: string, message: string): HookAbort => ({ abort: true, reason, message });

/** Identifies one payment between the verify and settle steps by its payer and nonce. */
function paymentKey(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const inner = (payload as { payload?: unknown }).payload;
  if (typeof inner !== 'object' || inner === null) return null;
  // a native payment: the sender account and its transaction nonce (an account's nonce is used once)
  const signed = (inner as { signedTransaction?: unknown }).signedTransaction;
  if (typeof signed === 'object' && signed !== null) {
    const header = (signed as { header?: unknown }).header;
    if (typeof header !== 'object' || header === null) return null;
    const { sender, nonce } = header as { sender?: unknown; nonce?: unknown };
    if (typeof sender !== 'string' || sender.length > 64) return null;
    if (typeof nonce !== 'number' && typeof nonce !== 'string') return null;
    return `ccd:${sender}:${String(nonce).slice(0, 24)}`;
  }
  const authorization = (inner as { authorization?: unknown }).authorization;
  if (typeof authorization !== 'object' || authorization === null) return null;
  const { from, nonce } = authorization as { from?: unknown; nonce?: unknown };
  if (typeof from !== 'string' || typeof nonce !== 'string' || from.length > 64 || nonce.length > 80)
    return null;
  return `${from.toLowerCase()}:${nonce.toLowerCase()}`;
}

/** The abort reason for a refusal: aa_not_accountable:<reason>, with the detail when there is one. */
function refusalReason(verdict: VerdictV2): string {
  if (verdict.reason === 'rate_limited') return `aa_throttled:${verdict.detail}`;
  // A binding conflict names owners and namespaces in its receipt, not in the response a stranger sees.
  if (verdict.reason === 'binding_conflict') return 'aa_not_accountable:binding_conflict';
  // Which registry runs an unreviewed module is for the operator's receipt, not for a stranger's response.
  if (verdict.reason === 'module_untrusted') return 'aa_not_accountable:module_untrusted';
  // A failed cross-check names the operator's nodes in its receipt only.
  if (verdict.reason === 'chain_read_failed' && typeof verdict.detail === 'object')
    return 'aa_not_accountable:chain_read_failed:crosscheck';
  const detail = 'detail' in verdict && typeof verdict.detail === 'string' ? `:${verdict.detail}` : '';
  const field = 'detail' in verdict && typeof verdict.detail === 'object' ? `:${verdict.detail.field}` : '';
  return `aa_not_accountable:${verdict.reason}${detail}${field}`;
}

/**
 * Whether a receipt is safe to list publicly. A receipt holds the payer's signed authorization, which anyone could
 * submit on chain until it is settled or expires. So a receipt is public only once it has a settlement, or its
 * authorization has expired (with a minute of margin), or it holds no authorization.
 */
export function isPublishable(receipt: AnyReceipt, nowUnix: number): boolean {
  if (receipt.settlement !== undefined) return true;
  const payment = receipt.body.payment;
  if (payment.payloadKind === 'ccd-exact-sponsored-v1') {
    // a native payment's transaction needs the sponsor's signature before anyone can submit it, so it is a weaker secret than an
    // EVM authorization, but the same rule is kept: public once settled, or once its own expiry has passed (with a minute)
    if (payment.transaction === null) return true;
    const expiry = Number(payment.transaction.expiry);
    return Number.isSafeInteger(expiry) && expiry + 60 < nowUnix;
  }
  const authorization = payment.authorization;
  if (authorization === null) return true;
  const validBefore = Number(authorization.validBefore);
  return Number.isSafeInteger(validBefore) && validBefore + 60 < nowUnix;
}

/**
 * The seller-side accountability gate. It implements the three x402 resource server hooks:
 * before verify (resolve the payer to an accountable agent, or refuse), before settle (a lighter recheck that
 * the answer still holds), and after settle (attach the settlement to the receipt). Every verdict gets a signed
 * receipt in the store, except a throttle past its small receipt budget.
 */
export class AccountabilityGate {
  private readonly policy: Policy;
  private readonly registry: RegistryAddresses;
  private readonly now: () => number;
  private readonly clientBuckets: KeyedTokenBuckets;
  private readonly payerBuckets: KeyedTokenBuckets;
  private readonly throttleReceipts: KeyedTokenBuckets;
  private readonly cheapRefusalReceipts: KeyedTokenBuckets;
  private readonly limiter: ConcurrencyLimiter;
  private readonly pending = new Map<string, Pending>();
  private readonly ttlMs: number;
  private readonly maxPending: number;
  private readonly staticPins = new Map<string, Pin>();

  constructor(private readonly options: GateOptions) {
    this.policy = options.policy ?? DEFAULT_POLICY;
    // A bad namespace list is a configuration error, found when the gate is built, not on the first payment.
    if (this.policy.acceptNamespaces !== undefined) parseAcceptNamespaces(this.policy.acceptNamespaces);
    if (
      this.policy.modules !== undefined &&
      this.policy.modules !== 'refuse' &&
      this.policy.modules !== 'record'
    )
      throw new Error('policy.modules must be "refuse" or "record"');
    if (
      this.policy.mandate !== undefined &&
      this.policy.mandate !== 'off' &&
      this.policy.mandate !== 'enforce' &&
      this.policy.mandate !== 'require'
    )
      throw new Error('policy.mandate must be "off", "enforce" or "require"');
    // an attestation policy is a pair: the mode and what it asks. Either alone is a configuration error found at start-up.
    if (this.policy.attestation !== undefined) {
      if (this.policy.attestation !== 'record' && this.policy.attestation !== 'require')
        throw new Error('policy.attestation must be "record" or "require" (leave it out for off)');
      const parsed = parseAttestationRequirement(this.policy.attestationRequirement);
      if (!parsed.ok) throw new Error(`policy.attestationRequirement is not usable: ${parsed.why}`);
    } else if (this.policy.attestationRequirement !== undefined) {
      throw new Error('policy.attestationRequirement needs policy.attestation');
    }
    this.registry = options.registry ?? TESTNET_REGISTRY;
    this.now = options.now ?? Date.now;
    const limits: GateLimits = { ...DEFAULT_LIMITS, ...options.limits };
    this.clientBuckets = new KeyedTokenBuckets(limits.client, this.now);
    this.payerBuckets = new KeyedTokenBuckets(limits.payer, this.now);
    this.throttleReceipts = new KeyedTokenBuckets(limits.throttleReceipt, this.now);
    this.cheapRefusalReceipts = new KeyedTokenBuckets(limits.cheapRefusalReceipt, this.now);
    this.limiter = new ConcurrencyLimiter(limits.maxConcurrentResolves);
    this.ttlMs = (options.pendingTtlSeconds ?? 900) * 1000;
    this.maxPending = options.maxPending ?? MAX_PENDING;
    for (const [address, pin] of Object.entries(options.staticPins ?? {})) {
      if (!ADDRESS.test(address)) throw new Error('a static pin is keyed by an EVM address');
      this.staticPins.set(address.toLowerCase(), pin);
    }
  }

  /** Charges one payment-bearing request to a client. The web layer calls this before the x402 middleware runs. */
  admitClient(client: string, cost = 1): Take {
    return this.clientBuckets.take(client, cost);
  }

  /** The x402 `onBeforeVerify` hook. An unexpected error refuses the payment, it never lets it through. */
  async beforeVerify(ctx: PaymentHookContext): Promise<HookAbort | void> {
    try {
      return await this.verify(ctx);
    } catch {
      this.emit({ event: 'unavailable', reason: 'internal' });
      return abort(
        'aa_unavailable:internal',
        'The seller could not check the payer, so the payment was not accepted.',
      );
    }
  }

  private async verify(ctx: PaymentHookContext): Promise<HookAbort | void> {
    const started = performance.now();
    const scope = currentScope();

    if (scope?.client !== undefined && scope.clientAdmitted !== true) {
      scope.clientAdmitted = true;
      const taken = this.admitClient(scope.client);
      if (!taken.ok) {
        scope.throttle = { detail: 'client', retryAfterSeconds: taken.retryAfterSeconds };
        this.emit({ event: 'throttled', detail: 'client', ms: elapsed(started) });
        return abort('aa_throttled:client', 'Too many payment attempts from this client. Try again later.');
      }
    }

    // Never evict a waiting payment to make room: when the table is full, new payments wait.
    this.sweep();
    if (this.pending.size >= this.maxPending) {
      if (scope !== undefined) scope.throttle = { detail: 'capacity', retryAfterSeconds: 5 };
      this.emit({ event: 'throttled', detail: 'capacity', ms: elapsed(started) });
      return abort('aa_throttled:capacity', 'The seller is handling too many payments. Try again later.');
    }

    let requirements: X402Requirements;
    try {
      requirements = parseRequirements(ctx.requirements);
    } catch {
      this.emit({ event: 'unavailable', reason: 'requirements' });
      return abort('aa_unavailable:requirements', 'The seller payment requirements are not usable.');
    }

    // The signer is recovered first, with no chain read, so pins and throttles are keyed on who really signed.
    // A native payment has no recovered key: its sender account is only CLAIMED until resolveV2 has checked the signature
    // against the account's keys, so what a forger can choose (the sender it names) never keys a throttle: those are keyed
    // by the client. The claimed sender selects a pin, which can only narrow a payment that is then refused for its signature.
    const nowUnix = Math.floor(this.now() / 1000);
    const native = isCcdRequirements(requirements);
    const early = native
      ? undefined
      : await evaluatePayment(ctx.paymentPayload, requirements, { policy: this.policy, nowUnix });
    const claimedSender = native
      ? evaluateCcdPayment(ctx.paymentPayload, requirements, {
          allowedNetworks: this.policy.allowedNetworks,
          nowUnix,
        }).payment.transaction?.sender
      : undefined;
    const signer = native ? claimedSender : early?.recovered?.address.toLowerCase();
    // what the throttles are keyed on: the recovered signer, or for a native payment the client that sent it
    const throttleKey = native ? `ccd-client:${scope?.client ?? 'unknown'}` : signer;
    const pinned = this.pinFor(signer);
    const policy: Policy = pinned.pin === undefined ? this.policy : { ...this.policy, pin: pinned.pin };

    let throttle: { detail: RateLimitDetail; retryAfterSeconds: number } | undefined;
    const admission = (who: { address: string }): Admission => {
      // Take the slot first, so a payer is not charged an allowance token for a payment the cap turned away.
      const release = this.limiter.tryAcquire();
      if (release === null) {
        throttle = { detail: 'capacity', retryAfterSeconds: 1 };
        return { ok: false, detail: 'capacity' };
      }
      const taken = this.payerBuckets.take(native ? throttleKey! : who.address.toLowerCase());
      if (!taken.ok) {
        release();
        throttle = { detail: 'payer', retryAfterSeconds: taken.retryAfterSeconds };
        return { ok: false, detail: 'payer' };
      }
      return { ok: true, release };
    };

    // A signer with no pin of its own, on a token an earlier signer was pinned to, continues that relationship if the
    // owner is the same (the owner of a rotated key is the owner of the agent). A static pin, or a pin the signer already
    // has, is in the policy and wins: continuity is asked only when the policy has no pin.
    const book = this.options.tofu?.book;
    const continuity =
      book === undefined
        ? undefined
        : (selected: { tokenId: string; keyOwner: string }) => {
            const found = book.byToken(selected.tokenId);
            return found === undefined
              ? undefined
              : { owner: found.record.owner, previousSigner: found.signer };
          };

    const resolution = await resolveV2({
      paymentPayload: ctx.paymentPayload,
      requirements,
      policy,
      reader: this.options.reader,
      registry: this.registry,
      ...(this.options.trustedModules ? { trustedModules: this.options.trustedModules } : {}),
      ...(continuity ? { continuity } : {}),
      ...(this.options.attestations
        ? { presentations: (sha: string) => this.options.attestations!.get(sha) }
        : {}),
      nowUnix,
      admission,
      recorder: this.recorderBody(),
      ...(pinned.priorToken !== undefined ? { priorToken: pinned.priorToken } : {}),
    });
    const verdict = resolution.verdict;

    if (verdict.reason === 'rate_limited') {
      if (scope !== undefined && throttle !== undefined) scope.throttle = throttle;
      // A throttle writes a receipt only within a small per-payer budget, so a flood cannot fill the store.
      const budget =
        throttleKey === undefined ? { ok: false as const } : this.throttleReceipts.take(throttleKey);
      this.emit({
        event: 'throttled',
        detail: verdict.detail,
        ms: elapsed(started),
        ...(signer ? { payer: signer } : {}),
      });
      if (!budget.ok)
        return abort(`aa_throttled:${verdict.detail}`, 'Too many payments from this payer. Try again later.');
    }

    // A refusal that needed no chain read (a malformed or badly signed payment) costs a stranger almost nothing to
    // cause, so it gets a receipt only within a small budget per client. The rest are refused without one.
    if (
      verdict.decision === 'refuse' &&
      resolution.body.chain === null &&
      verdict.reason !== 'rate_limited' &&
      verdict.reason !== 'chain_read_failed' &&
      !this.cheapRefusalReceipts.take(scope?.client ?? 'unknown').ok
    ) {
      this.emit({ event: 'verify', ms: elapsed(started), decision: 'refuse', reason: verdict.reason });
      return abort(refusalReason(verdict), `The payment was refused (${verdict.reason}).`);
    }

    let receipt: ReceiptV2;
    try {
      // A refusal is low priority in the store: it must not use up the room that accepted payments need.
      receipt = await this.seal(resolution.body, verdict.decision === 'refuse', resolution.attachments);
    } catch {
      this.emit({ event: 'unavailable', reason: 'store' });
      if (verdict.decision === 'refuse') {
        // The payment is refused either way. Only the receipt is missing.
        return abort(refusalReason(verdict), `The payment was refused (${verdict.reason}).`);
      }
      return abort(
        'aa_unavailable:store',
        'The seller could not record a receipt, so the payment was not accepted.',
      );
    }
    if (scope !== undefined) scope.receiptId = receipt.id;

    this.emit({
      event: 'verify',
      ms: elapsed(started),
      decision: verdict.decision,
      reason: verdict.reason,
      receiptId: receipt.id,
      ...(signer ? { payer: signer } : {}),
      ...(resolution.body.chain ? { blockHeight: resolution.body.chain.block.height } : {}),
      // an accepted native payment from an agent whose wallet is its owner's own account is flagged for the operator
      ...(native && verdict.decision === 'accept' && resolution.body.decoded?.agentWalletIsOwner === true
        ? { weakAttribution: true }
        : {}),
    });

    if (verdict.reason === 'rate_limited') {
      return abort(`aa_throttled:${verdict.detail}`, 'Too many payments from this payer. Try again later.');
    }
    if (verdict.decision === 'refuse') {
      return abort(
        refusalReason(verdict),
        `The payer is not accountable (${verdict.reason}). Receipt ${receipt.id}.`,
      );
    }

    const key = paymentKey(ctx.paymentPayload);
    if (signer === undefined || resolution.body.decoded === null) {
      return abort('aa_unavailable:state', 'The seller could not keep the verification state.');
    }
    try {
      await this.recordPin(signer, resolution.body, receipt.id, nowUnix, pinned.fromStatic);
    } catch {
      this.emit({ event: 'unavailable', reason: 'pins' });
      return abort(
        'aa_unavailable:pins',
        'The seller could not record the payer pin, so the payment was not accepted.',
      );
    }
    if (key !== null) {
      this.sweep();
      this.pending.set(key, {
        verify: receipt,
        requirements,
        policy,
        priorToken: pinned.priorToken,
        payer: signer,
        expiresAtMs: this.now() + this.ttlMs,
        final: undefined,
      });
    }
    return undefined;
  }

  /**
   * The x402 `onBeforeSettle` hook. If the last finalized block has not moved since verify, the verify result is
   * reused. Otherwise the two registry reads are repeated at the new block, pinned to the owner and token seen at
   * verify, so any change in who stands behind the key refuses the settlement.
   */
  async beforeSettle(ctx: PaymentHookContext): Promise<HookAbort | void> {
    try {
      return await this.settle(ctx);
    } catch {
      const key = paymentKey(ctx.paymentPayload);
      if (key !== null) this.pending.delete(key);
      this.emit({ event: 'unavailable', reason: 'internal' });
      return abort(
        'aa_unavailable:internal',
        'The seller could not re-check the payer, so the payment was not settled.',
      );
    }
  }

  private async settle(ctx: PaymentHookContext): Promise<HookAbort | void> {
    const started = performance.now();
    const scope = currentScope();
    const key = paymentKey(ctx.paymentPayload);
    const pending = key === null ? undefined : this.pending.get(key);
    if (key === null || pending === undefined || pending.expiresAtMs < this.now()) {
      if (key !== null) this.pending.delete(key);
      this.emit({ event: 'unavailable', reason: 'no_verify_record' });
      return abort(
        'aa_unavailable:no_verify_record',
        'The seller has no verification record for this payment, so it was not settled.',
      );
    }

    const verifyBody = pending.verify.body;
    const verifyBlock = verifyBody.chain?.block.hash;
    let latest: BlockInfo | undefined;
    try {
      latest = await this.options.reader.finalizedBlock();
    } catch {
      latest = undefined;
    }

    let mode: 'reused' | 'reread';
    let body: ReceiptBodyV2;
    let attachments: ReceiptV2['attachments'] | undefined;
    if (
      latest !== undefined &&
      latest.finalized &&
      verifyBlock !== undefined &&
      latest.hash === verifyBlock
    ) {
      mode = 'reused';
      body = { ...verifyBody, settle: { mode, verifyReceiptId: pending.verify.id } };
      attachments = pending.verify.attachments;
    } else {
      mode = 'reread';
      const selected = verifyBody.decoded?.selected;
      const pin: Pin = {
        ...(selected ? { expectedOwner: selectedOwner(selected) } : {}),
        ...(selected?.tokenId ? { expectedToken: selected.tokenId } : {}),
      };
      const resolution = await resolveV2({
        paymentPayload: ctx.paymentPayload,
        requirements: pending.requirements,
        policy: { ...this.policy, pin },
        reader: this.options.reader,
        registry: this.registry,
        ...(this.options.trustedModules ? { trustedModules: this.options.trustedModules } : {}),
        ...(this.options.attestations
          ? { presentations: (sha: string) => this.options.attestations!.get(sha) }
          : {}),
        nowUnix: Math.floor(this.now() / 1000),
        ...(latest !== undefined ? { block: latest } : {}),
        settle: { mode, verifyReceiptId: pending.verify.id },
        recorder: this.recorderBody(),
      });
      body = resolution.body;
      attachments = resolution.attachments;
    }

    let receipt: ReceiptV2;
    try {
      receipt = await this.seal(body, false, attachments);
    } catch {
      this.pending.delete(key);
      this.emit({ event: 'unavailable', reason: 'store' });
      return abort(
        'aa_unavailable:store',
        'The seller could not record a receipt, so the payment was not settled.',
      );
    }
    if (scope !== undefined) scope.receiptId = receipt.id;
    const verdict = body.verdict;
    this.emit({
      event: 'settle',
      ms: elapsed(started),
      decision: verdict.decision,
      reason: verdict.reason,
      mode,
      receiptId: receipt.id,
      payer: pending.payer,
      ...(body.chain ? { blockHeight: body.chain.block.height } : {}),
    });

    if (verdict.decision === 'refuse') {
      this.pending.delete(key);
      const detail = 'detail' in verdict && typeof verdict.detail === 'string' ? `:${verdict.detail}` : '';
      return abort(
        `aa_not_accountable:${verdict.reason}${detail}`,
        `The payer changed between verify and settle (${verdict.reason}). Receipt ${receipt.id}.`,
      );
    }
    pending.final = receipt;
    return undefined;
  }

  /** The x402 `onAfterSettle` hook. Attaches the settlement to the receipt that stands for the payment. */
  async afterSettle(ctx: SettleResultHookContext): Promise<void> {
    const key = paymentKey(ctx.paymentPayload);
    const pending = key === null ? undefined : this.pending.get(key);
    if (key !== null) this.pending.delete(key);
    if (pending === undefined) return;
    const settlement = readSettlement(ctx.result);
    if (settlement === null) {
      this.emit({ event: 'unavailable', reason: 'settlement_shape' });
      return;
    }
    const receiptId = (pending.final ?? pending.verify).id;
    try {
      await this.options.store.appendSettlement(receiptId, settlement, Math.floor(this.now() / 1000));
      this.emit({
        event: 'settled',
        receiptId,
        payer: pending.payer,
        transaction: settlement.transactionHash,
      });
    } catch {
      this.emit({ event: 'unavailable', reason: 'store' });
    }
  }

  /** The x402 `onSettleFailure` hook. Forgets the payment; the receipt already stored stands without a settlement. */
  async settleFailed(ctx: PaymentHookContext): Promise<void> {
    const key = paymentKey(ctx.paymentPayload);
    if (key !== null) this.pending.delete(key);
  }

  /** Registers the gate's hooks on an x402 resource server (or anything with the same registration methods). */
  attach(server: HookTarget): void {
    server.onBeforeVerify((ctx) => this.beforeVerify(ctx));
    server.onBeforeSettle((ctx) => this.beforeSettle(ctx));
    server.onAfterSettle((ctx) => this.afterSettle(ctx));
    server.onSettleFailure(async (ctx) => this.settleFailed(ctx));
  }

  /** What a receipt says about its recorder: the address, and the namespaces it is bound under when the gate was told. */
  private recorderBody(): { address: string; namespaces?: readonly string[] } {
    const namespaces = this.options.recorderNamespaces;
    return {
      address: this.options.recorder.address,
      ...(namespaces !== undefined && namespaces.length > 0 ? { namespaces } : {}),
    };
  }

  private pinFor(signer: string | undefined): {
    pin?: Pin;
    priorToken?: string;
    fromStatic: boolean;
  } {
    if (signer === undefined) return { fromStatic: false };
    const fixed = this.staticPins.get(signer);
    if (fixed !== undefined) {
      return {
        pin: fixed,
        ...(fixed.expectedToken ? { priorToken: fixed.expectedToken } : {}),
        fromStatic: true,
      };
    }
    const record = this.options.tofu?.book.get(signer);
    if (record === undefined) return { fromStatic: false };
    const pinToken = this.options.tofu?.pin === 'owner+token';
    return {
      pin: { expectedOwner: record.owner, ...(pinToken ? { expectedToken: record.token } : {}) },
      priorToken: record.token,
      fromStatic: false,
    };
  }

  /** Trust on first use: remember the owner and token of the first accepted receipt, and track the latest token. */
  private async recordPin(
    signer: string,
    body: ReceiptBodyV2,
    receiptId: string,
    nowUnix: number,
    fromStatic: boolean,
  ): Promise<void> {
    const tofu = this.options.tofu;
    // Pins stay keyed by the signer key. The owner and token they hold are those of the selected match.
    const selected = body.decoded?.selected;
    if (tofu === undefined || fromStatic || selected == null) return;
    const existing = tofu.book.get(signer);
    if (existing === undefined) {
      // A continued signer inherits the pin record of the signer it continues: the first receipt and the first time seen
      // stay those of the relationship, not of the new key. It does so only for the owner the record names.
      const previous = body.pin.result === 'continued' ? tofu.book.get(body.pin.previousSigner) : undefined;
      const owner = selectedOwner(selected);
      const inherits = previous !== undefined && previous.owner === owner;
      await tofu.book.put(signer, {
        owner,
        token: selected.tokenId,
        firstReceiptId: inherits ? previous.firstReceiptId : receiptId,
        firstSeenUnix: inherits ? previous.firstSeenUnix : nowUnix,
        updatedUnix: nowUnix,
      });
    } else if (existing.owner !== selectedOwner(selected)) {
      // A pin appeared for another owner while this payment was being checked. Do not accept it under the old pin.
      throw new Error('the pin changed while the payment was being checked');
    } else if (existing.token !== selected.tokenId) {
      await tofu.book.put(signer, { ...existing, token: selected.tokenId, updatedUnix: nowUnix });
    }
  }

  private async seal(
    body: ReceiptBodyV2,
    lowPriority = false,
    attachments?: ReceiptV2['attachments'],
  ): Promise<ReceiptV2> {
    const signed = await finalizeReceiptV2(body, { recorder: this.options.recorder });
    // attachments are outside the signed body and the receipt id: the body holds the hash of the presentation they carry
    const receipt: ReceiptV2 = attachments === undefined ? signed : { ...signed, attachments };
    await this.options.store.appendReceipt(receipt, Math.floor(this.now() / 1000), { lowPriority });
    return receipt;
  }

  private sweep(): void {
    const t = this.now();
    // Only expired entries are dropped. A payment that is waiting to settle is never evicted to make room.
    for (const [key, entry] of this.pending) if (entry.expiresAtMs < t) this.pending.delete(key);
  }

  private emit(event: GateEvent): void {
    try {
      // A receipt id is a capability to fetch the full receipt, so logs carry only a prefix, enough to correlate.
      this.options.log?.(
        event.receiptId === undefined ? event : { ...event, receiptId: event.receiptId.slice(0, 16) },
      );
    } catch {
      // Logging must never change a verdict.
    }
  }
}

/** The registration methods of an x402 resource server that the gate uses. */
export interface HookTarget {
  onBeforeVerify(hook: (ctx: PaymentHookContext) => Promise<HookAbort | void>): unknown;
  onBeforeSettle(hook: (ctx: PaymentHookContext) => Promise<HookAbort | void>): unknown;
  onAfterSettle(hook: (ctx: SettleResultHookContext) => Promise<void>): unknown;
  onSettleFailure(hook: (ctx: PaymentHookContext) => Promise<void>): unknown;
}

function readSettlement(result: unknown): Settlement | null {
  if (typeof result !== 'object' || result === null) return null;
  const r = result as { success?: unknown; transaction?: unknown; network?: unknown };
  if (r.success !== true) return null;
  if (typeof r.network !== 'string' || !NETWORK.test(r.network)) return null;
  // an EVM hash has its 0x prefix, a Concordium hash is 64 hex characters without one
  const hash = r.network.startsWith('ccd:') ? CCD_TX_HASH : TX_HASH;
  if (typeof r.transaction !== 'string' || !hash.test(r.transaction)) return null;
  return { network: r.network, transactionHash: r.transaction };
}

const elapsed = (started: number): number => Math.round((performance.now() - started) * 10) / 10;
