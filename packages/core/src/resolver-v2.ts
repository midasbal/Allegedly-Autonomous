import { ChainReadError, classifyChainError } from './chain/pacer.js';
import type { BlockInfo, ChainReader } from './chain/reader.js';
import { decideV2, referenceOwnerV2, type NamespaceView } from './decide-v2.js';
import { defaultAcceptNamespaces, parseAcceptNamespaces } from './namespaces.js';
import { evaluatePayment } from './payment.js';
import { DEFAULT_POLICY, policyHash } from './policy.js';
import {
  BINDING_KEY_TYPE,
  TESTNET_REGISTRY,
  readAgentByExternalReferenceExt,
  readAgentOf,
  readOwnerOfKey,
} from './registry.js';
import { classifyContext, type Admission } from './resolver.js';
import type {
  Policy,
  ReceiptContext,
  ReceiptRead,
  ReceiptSettleCheck,
  RegistryAddresses,
  X402Requirements,
} from './types.js';
import type { PolicyV2, ReceiptBodyV2, ReceiptReadV2, VerdictV2 } from './types-v2.js';

export interface ResolveInputV2 {
  /** The decoded x402 PaymentPayload (not the base64 header). */
  paymentPayload: unknown;
  requirements: X402Requirements;
  /** The policy. Without acceptNamespaces, the default for the payment's chain applies. */
  policy?: Policy;
  reader: ChainReader;
  admission?: (signer: { address: string; publicKey: string }) => Admission | Promise<Admission>;
  /** A finalized block the caller already fetched. Without it the resolver asks the node for the latest. */
  block?: BlockInfo;
  settle?: ReceiptSettleCheck;
  registry?: RegistryAddresses;
  nowUnix?: number;
  /** A token id from a prior receipt, used only to explain a refusal. */
  priorToken?: string;
  recorder?: { address: string };
}

export interface ResolutionV2 {
  verdict: VerdictV2;
  body: ReceiptBodyV2;
}

/** The policy as the receipt records it: the same policy with the accepted namespaces made explicit. */
export function effectivePolicy(policy: Policy, paymentNetwork: string): PolicyV2 {
  const acceptNamespaces =
    policy.acceptNamespaces === undefined
      ? defaultAcceptNamespaces(paymentNetwork)
      : parseAcceptNamespaces(policy.acceptNamespaces);
  return { ...policy, acceptNamespaces };
}

const toReadV2 = (read: ReceiptRead, namespace?: string): ReceiptReadV2 => ({
  kind: 'contract',
  ...read,
  ...(namespace !== undefined ? { namespace } : {}),
});

/**
 * Resolves the accountable Concordium agent behind an x402 EVM payment, as receipt v2.
 *
 * It reads ownerOfKey and agentByExternalReference for every accepted namespace at one pinned finalized block. The reads
 * are started together: the two contract module lookups are identical across namespaces, so the reader's pacer serves
 * them once, and the remaining reads are distinct node requests that each take their own pacer slot.
 */
export async function resolveV2(input: ResolveInputV2): Promise<ResolutionV2> {
  const basePolicy = input.policy ?? DEFAULT_POLICY;
  const policy = effectivePolicy(basePolicy, input.requirements.network);
  const registry = input.registry ?? TESTNET_REGISTRY;
  const nowUnix = input.nowUnix ?? Math.floor(Date.now() / 1000);

  const evaluation = await evaluatePayment(input.paymentPayload, input.requirements, {
    policy: basePolicy,
    nowUnix,
  });

  const assemble = (parts: {
    verdict: VerdictV2;
    chain: ReceiptBodyV2['chain'];
    reads: ReceiptReadV2[];
    decoded: ReceiptBodyV2['decoded'];
    pin: ReceiptBodyV2['pin'];
    matched: string | null;
    context?: ReceiptContext;
  }): ResolutionV2 => {
    const { payloadKind, ...paymentRest } = evaluation.payment;
    const body: ReceiptBodyV2 = {
      type: 'allegedly-autonomous/receipt',
      kind: 'resolution',
      notice: 'Resolution receipt. Not proof of payment.',
      observedAtUnix: String(nowUnix),
      payment: { ...paymentRest, payloadKind: 'evm-exact-eip3009', payloadForm: payloadKind },
      payer:
        evaluation.recovered === null
          ? null
          : {
              kind: 'evm-key',
              publicKey: evaluation.recovered.publicKey,
              address: evaluation.recovered.address,
            },
      chain: parts.chain,
      binding: { keyType: BINDING_KEY_TYPE, accepted: policy.acceptNamespaces, matched: parts.matched },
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
  const noChain = (verdict: VerdictV2): ResolutionV2 =>
    assemble({ verdict, chain: null, reads: [], decoded: null, pin: { result: 'none' }, matched: null });

  if (evaluation.verdict !== null || evaluation.recovered === null) {
    return noChain(evaluation.verdict ?? { decision: 'refuse', reason: 'signature_mismatch' });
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
      return noChain({ decision: 'refuse', reason: 'rate_limited', detail: admission.detail });
    }
    release = admission.release;
  }

  try {
    const genesisHash = await input.reader.genesisHash();
    const block = input.block ?? (await input.reader.finalizedBlock());
    if (!block.finalized)
      throw new ChainReadError('block_unavailable', 'the reader returned a block that is not finalized');

    // every accepted namespace, both reads, at the one pinned block
    const perNamespace = await Promise.all(
      policy.acceptNamespaces.map(async (namespace) => {
        const [owner, agent] = await Promise.all([
          readOwnerOfKey(input.reader, registry, publicKey, block.hash, namespace),
          readAgentByExternalReferenceExt(input.reader, registry, publicKey, block.hash, namespace),
        ]);
        return { namespace, owner, agent };
      }),
    );
    const views: NamespaceView[] = perNamespace.map((p) => ({
      namespace: p.namespace,
      key: p.owner.record,
      agent: p.agent.record,
    }));
    const reads: ReceiptReadV2[] = perNamespace.flatMap((p) => [
      toReadV2(p.owner.read, p.namespace),
      toReadV2(p.agent.read, p.namespace),
    ]);
    const decision = decideV2({ views, policy });

    let context: ReceiptContext | undefined;
    const knownToken = policy.pin?.expectedToken ?? input.priorToken;
    if (decision.verdict.decision === 'refuse' && knownToken !== undefined) {
      try {
        const prior = await readAgentOf(input.reader, registry, knownToken, block.hash);
        reads.push(toReadV2(prior.read));
        context = {
          token: knownToken,
          classification: classifyContext({
            record: prior.record,
            referenceOwner: referenceOwnerV2(views, policy),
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
      matched: decision.decoded.selected?.namespace ?? null,
      ...(context ? { context } : {}),
    });
  } catch (error) {
    return noChain({ decision: 'refuse', reason: 'chain_read_failed', detail: classifyChainError(error) });
  } finally {
    release?.();
  }
}
