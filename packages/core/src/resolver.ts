import { classifyChainError, ChainReadError } from './chain/pacer.js';
import type { BlockInfo, ChainReader } from './chain/reader.js';
import { evaluatePayment } from './payment.js';
import { DEFAULT_POLICY, policyHash } from './policy.js';
import {
  BINDING_KEY_TYPE,
  BINDING_NAMESPACE,
  TESTNET_REGISTRY,
  readAgentByExternalReference,
  readAgentOf,
  readOwnerOfKey,
  type AgentRecord,
  type KeyRecord,
} from './registry.js';
import type {
  ContextClassification,
  Policy,
  PinResult,
  RateLimitDetail,
  ReceiptBody,
  ReceiptContext,
  ReceiptDecoded,
  ReceiptRead,
  ReceiptSettleCheck,
  RegistryAddresses,
  Verdict,
  X402Requirements,
} from './types.js';

export interface Decision {
  verdict: Verdict;
  pin: PinResult;
  decoded: ReceiptDecoded;
}

/**
 * The accountability decision, as a pure function of what the two registries returned at one block.
 *
 * Accept only if the key's registry record and the agent returned for that key are both Active and have
 * the same owner. A configured pin is checked last, so it only ever narrows an accept.
 */
export function decide(input: {
  key: KeyRecord | null;
  agent: AgentRecord | null;
  policy: Policy;
}): Decision {
  const { key, agent, policy } = input;
  const decoded: ReceiptDecoded = {
    keyOwner: key?.owner ?? null,
    keyStatus: key?.status ?? null,
    agentOwner: agent?.owner ?? null,
    agentStatus: agent?.status ?? null,
    tokenId: agent?.tokenId ?? null,
    agentWallet: agent?.agentWallet ?? null,
  };
  const refuse = (
    reason: 'key_not_bound' | 'key_revoked' | 'key_bound_no_active_agent' | 'owner_mismatch',
  ): Decision => ({ verdict: { decision: 'refuse', reason }, pin: { result: 'none' }, decoded });

  if (key === null) return refuse('key_not_bound');
  if (key.status !== 'Active') return refuse('key_revoked');
  if (agent === null || agent.status !== 'Active') return refuse('key_bound_no_active_agent');
  if (key.owner !== agent.owner) return refuse('owner_mismatch');

  const pin = policy.pin;
  if (pin?.expectedOwner !== undefined && pin.expectedOwner !== key.owner) {
    const detail = { field: 'owner' as const, expected: pin.expectedOwner, got: key.owner };
    return {
      verdict: { decision: 'refuse', reason: 'pin_mismatch', detail },
      pin: { result: 'fail', ...detail },
      decoded,
    };
  }
  if (pin?.expectedToken !== undefined && pin.expectedToken !== agent.tokenId) {
    const detail = { field: 'token' as const, expected: pin.expectedToken, got: agent.tokenId };
    return {
      verdict: { decision: 'refuse', reason: 'pin_mismatch', detail },
      pin: { result: 'fail', ...detail },
      decoded,
    };
  }
  return {
    verdict: { decision: 'accept', reason: 'accountable' },
    pin: pin === undefined ? { result: 'none' } : { result: 'pass' },
    decoded,
  };
}

/**
 * Context for a refusal, not a verdict: what happened to a token that was expected to stand behind the key.
 *
 * Rules (observed on testnet): a revoked record has status Revoked; a transferred record belongs to a
 * different owner than the one the relationship refers to; an unlinked record is Active, has the same
 * owner, and carries no external reference.
 */
export function classifyContext(input: {
  record: AgentRecord | null;
  referenceOwner: string | null;
}): ContextClassification {
  const { record, referenceOwner } = input;
  if (record === null) return 'unknown';
  if (record.status === 'Revoked') return 'revoked';
  if (referenceOwner !== null && record.owner !== referenceOwner) return 'transferred';
  if (!record.hasExternalReference) return 'unlinked';
  return 'unknown';
}

/**
 * A seller's decision to admit or throttle a payment after the signer is known and before any chain read.
 * An admitted call holds a slot until release() is called, which resolve() does when it is done.
 */
export type Admission = { ok: true; release(): void } | { ok: false; detail: RateLimitDetail };

export interface ResolveInput {
  /** The decoded x402 PaymentPayload (not the base64 header). */
  paymentPayload: unknown;
  requirements: X402Requirements;
  policy?: Policy;
  reader: ChainReader;
  /**
   * Called once the payment has passed every pre-check and its signer has been recovered, and before any
   * chain read. Keying throttles on this recovered signer, not on the `from` field the payer claims, stops
   * one party from using up another party's allowance.
   */
  admission?: (signer: { address: string; publicKey: string }) => Admission | Promise<Admission>;
  /** A finalized block the caller already fetched. Without it the resolver asks the node for the latest. */
  block?: BlockInfo;
  /** Marks the receipt as the settle-phase re-check of an earlier verify receipt. */
  settle?: ReceiptSettleCheck;
  registry?: RegistryAddresses;
  /** The counterparty clock in unix seconds. Defaults to the current time. */
  nowUnix?: number;
  /** A token id from a prior receipt, used only to explain a refusal. */
  priorToken?: string;
  /** Recorded inside the hashed body when the receipt will be signed. */
  recorder?: { address: string };
}

export interface Resolution {
  verdict: Verdict;
  body: ReceiptBody;
}

/**
 * Resolves the accountable Concordium agent behind an x402 EVM payment.
 *
 * Cheap pre-checks and the unsupported-signature rule run first, then the signer key is recovered, and
 * only then does the resolver read the chain, pinned to one finalized block. Any chain failure refuses.
 */
export async function resolve(input: ResolveInput): Promise<Resolution> {
  const policy = input.policy ?? DEFAULT_POLICY;
  const registry = input.registry ?? TESTNET_REGISTRY;
  const nowUnix = input.nowUnix ?? Math.floor(Date.now() / 1000);

  const evaluation = await evaluatePayment(input.paymentPayload, input.requirements, { policy, nowUnix });

  const assemble = (parts: {
    verdict: Verdict;
    chain: ReceiptBody['chain'];
    reads: ReceiptRead[];
    decoded: ReceiptDecoded | null;
    pin: PinResult;
    context?: ReceiptContext;
  }): Resolution => {
    const body: ReceiptBody = {
      type: 'allegedly-autonomous/receipt',
      kind: 'resolution',
      notice: 'Resolution receipt. Not proof of payment.',
      observedAtUnix: String(nowUnix),
      payment: evaluation.payment,
      recovered: evaluation.recovered,
      chain: parts.chain,
      binding: { namespace: BINDING_NAMESPACE, keyType: BINDING_KEY_TYPE },
      reads: parts.reads,
      decoded: parts.decoded,
      policy,
      policyHash: policyHash(policy),
      pin: parts.pin,
      verdict: parts.verdict,
      ...(parts.context ? { context: parts.context } : {}),
      ...(input.settle ? { settle: input.settle } : {}),
      ...(input.recorder ? { recorder: { address: input.recorder.address } } : {}),
    };
    return { verdict: parts.verdict, body };
  };

  if (evaluation.verdict !== null || evaluation.recovered === null) {
    const verdict: Verdict = evaluation.verdict ?? { decision: 'refuse', reason: 'signature_mismatch' };
    return assemble({ verdict, chain: null, reads: [], decoded: null, pin: { result: 'none' } });
  }
  const publicKey = evaluation.recovered.publicKey;

  let release: (() => void) | undefined;
  if (input.admission !== undefined) {
    let admission: Admission;
    try {
      admission = await input.admission({ address: evaluation.recovered.address, publicKey });
    } catch {
      // A broken admission check must never let a payment through to the chain unchecked.
      admission = { ok: false, detail: 'capacity' };
    }
    if (!admission.ok) {
      return assemble({
        verdict: { decision: 'refuse', reason: 'rate_limited', detail: admission.detail },
        chain: null,
        reads: [],
        decoded: null,
        pin: { result: 'none' },
      });
    }
    release = admission.release;
  }

  try {
    const genesisHash = await input.reader.genesisHash();
    const block = input.block ?? (await input.reader.finalizedBlock());
    if (!block.finalized)
      throw new ChainReadError('block_unavailable', 'the reader returned a block that is not finalized');

    const [owner, agent] = await Promise.all([
      readOwnerOfKey(input.reader, registry, publicKey, block.hash),
      readAgentByExternalReference(input.reader, registry, publicKey, block.hash),
    ]);
    const decision = decide({ key: owner.record, agent: agent.record, policy });
    const reads: ReceiptRead[] = [owner.read, agent.read];

    let context: ReceiptContext | undefined;
    const knownToken = policy.pin?.expectedToken ?? input.priorToken;
    if (decision.verdict.decision === 'refuse' && knownToken !== undefined) {
      try {
        const prior = await readAgentOf(input.reader, registry, knownToken, block.hash);
        reads.push(prior.read);
        context = {
          token: knownToken,
          classification: classifyContext({
            record: prior.record,
            referenceOwner: policy.pin?.expectedOwner ?? owner.record?.owner ?? null,
          }),
        };
      } catch {
        // Context is auxiliary. If it cannot be read, the verdict stands without it.
      }
    }

    return assemble({
      verdict: decision.verdict,
      chain: {
        network: `ccd:${genesisHash.slice(0, 32)}`,
        genesisHash,
        block: { hash: block.hash, height: block.height, slotTime: block.slotTime },
        keyRegistry: registry.keyRegistry,
        agentRegistry: registry.agentRegistry,
      },
      reads,
      decoded: decision.decoded,
      pin: decision.pin,
      ...(context ? { context } : {}),
    });
  } catch (error) {
    return assemble({
      verdict: { decision: 'refuse', reason: 'chain_read_failed', detail: classifyChainError(error) },
      chain: null,
      reads: [],
      decoded: null,
      pin: { result: 'none' },
    });
  } finally {
    release?.();
  }
}
