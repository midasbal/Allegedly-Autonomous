import {
  ATTESTATION_KEY,
  anchorText,
  applyAttestation,
  fromWireRequirement,
  presentationRefOf,
  toWireRequirement,
  presentationSha256,
  type PresentationLookup,
} from './attestation.js';
import { checkAttestation } from './attestation-sdk.js';
import { badgeShort } from './token-address.js';
import { ACCOUNTABILITY_EXTENSION_KEY } from './extension-key.js';
import { CrossCheckError } from './chain/failover-reader.js';
import { ChainReadError, classifyChainError } from './chain/pacer.js';
import type { BlockInfo, ChainReader } from './chain/reader.js';
import {
  decideNative,
  decideV2,
  referenceOwnerV2,
  type DecisionV2,
  type NamespaceView,
} from './decide-v2.js';
import { MANDATE_KEY, applyMandate } from './mandate.js';
import { defaultAcceptNamespaces, parseAcceptNamespaces } from './namespaces.js';
import {
  NETWORK_CONFIGS,
  isTrustedModule,
  networkByGenesis,
  type RegistryRole,
  type TrustedModules,
} from './networks.js';
import { canonicalHash } from './canonical-json.js';
import { CCD_ACCOUNT_NAMESPACE } from './namespaces.js';
import {
  ccdMandateTerms,
  ccdPaymentVerdict,
  evaluateCcdPayment,
  isCcdRequirements,
  tokenInvalidOf,
  verifyCcdSenderSignature,
} from './native-ccd.js';
import { evaluatePayment } from './payment.js';
import { DEFAULT_POLICY, policyHash } from './policy.js';
import {
  BINDING_KEY_TYPE,
  TESTNET_REGISTRY,
  readAgentByExternalReferenceExt,
  readAgentOf,
  readAgentOfExt,
  readAgentWallet,
  readMetadata,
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
import type {
  PolicyV2,
  ReceiptBodyV2,
  ReceiptNodeReadV2,
  ReceiptReadV2,
  ReceiptV2,
  UntrustedModule,
  VerdictV2,
} from './types-v2.js';
import { selectedOwner } from './types-v2.js';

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
  /**
   * Continuity of a relationship across signer keys. Called only for a payment that is otherwise accepted, with no pin of
   * its own in the policy, with the token and owner that were selected. It returns the pin an earlier signer holds for
   * that token, if any: the owner it is pinned to, and that signer's address. The same owner makes the new signer a
   * continuation of the old one; another owner refuses pin_mismatch. It must not hide a failure: if it throws, the
   * resolution fails.
   */
  continuity?: (selected: {
    tokenId: string;
    keyOwner: string;
  }) =>
    | Promise<{ owner: string; previousSigner: string } | undefined>
    | { owner: string; previousSigner: string }
    | undefined;
  /**
   * Finds an uploaded presentation by the hash a payment names. Needed only with policy.attestation. Without it, no payment
   * has an attestation.
   */
  presentations?: PresentationLookup;
  /**
   * The modules trusted to run the registries. Default: the set configured for the network whose genesis hash the reader
   * reports. A network with no configured set trusts nothing, so every module on it is untrusted.
   */
  trustedModules?: TrustedModules;
  nowUnix?: number;
  /** A token id from a prior receipt, used only to explain a refusal. */
  priorToken?: string;
  recorder?: { address: string; namespaces?: readonly string[] };
}

export interface ResolutionV2 {
  verdict: VerdictV2;
  body: ReceiptBodyV2;
  /** Data that goes beside the receipt and not in its body: the presentation an attestation check ran on. */
  attachments?: ReceiptV2['attachments'];
}

/** The policy as the receipt records it: the same policy with the accepted namespaces made explicit. */
export function effectivePolicy(policy: Policy, paymentNetwork: string): PolicyV2 {
  // a native payment binds no key: whatever EVM namespaces the policy accepts, its one "namespace" is the account itself
  const acceptNamespaces = paymentNetwork.startsWith('ccd:')
    ? [CCD_ACCOUNT_NAMESPACE]
    : policy.acceptNamespaces === undefined
      ? defaultAcceptNamespaces(paymentNetwork)
      : parseAcceptNamespaces(policy.acceptNamespaces);
  // "off" is written as nothing, so a receipt (and its policy hash) is the same as one made before attestations existed
  const { attestation, attestationRequirement, ...rest } = policy;
  if (attestation !== undefined && attestationRequirement === undefined)
    throw new Error('policy.attestation needs policy.attestationRequirement');
  return {
    ...rest,
    acceptNamespaces,
    modules: policy.modules ?? 'refuse',
    mandate: policy.mandate ?? 'off',
    ...(attestation !== undefined && attestationRequirement !== undefined
      ? { attestation, attestationRequirement: toWireRequirement(attestationRequirement) }
      : {}),
  };
}

/**
 * A view of a reader that remembers the module reference of each contract at each block for the length of one
 * resolution. A module reference at a block hash never changes, so this is not a cache across resolutions. It lets the
 * module check and the reads share the same two lookups instead of making them twice.
 */
function withModuleMemo(inner: ChainReader): ChainReader {
  const memo = new Map<string, Promise<string>>();
  return {
    genesisHash: () => inner.genesisHash(),
    finalizedBlock: () => inner.finalizedBlock(),
    blockInfo: (hash) => inner.blockInfo(hash),
    moduleRefAt: (contract, blockHash) => {
      const key = `${contract.index}:${contract.subindex}:${blockHash}`;
      let found = memo.get(key);
      if (found === undefined) {
        found = inner.moduleRefAt(contract, blockHash);
        memo.set(key, found);
        found.catch(() => memo.delete(key));
      }
      return found;
    },
    encodeParameter: (args) => inner.encodeParameter(args),
    invoke: (args) => inner.invoke(args),
    decodeReturn: (args) => inner.decodeReturn(args),
    // the attestation reads pass straight through when the reader has them, and are absent when it does not
    ...(inner.accountByCredId !== undefined
      ? { accountByCredId: (credId: string, blockHash: string) => inner.accountByCredId!(credId, blockHash) }
      : {}),
    ...(inner.cryptographicParameters !== undefined
      ? { cryptographicParameters: (blockHash: string) => inner.cryptographicParameters!(blockHash) }
      : {}),
    ...(inner.accountKeys !== undefined
      ? { accountKeys: (address: string, blockHash: string) => inner.accountKeys!(address, blockHash) }
      : {}),
    ...(inner.transactionByHash !== undefined
      ? { transactionByHash: (hash: string) => inner.transactionByHash!(hash) }
      : {}),
    ...(inner.tokenInfo !== undefined
      ? { tokenInfo: (tokenId: string, blockHash: string) => inner.tokenInfo!(tokenId, blockHash) }
      : {}),
    ...(inner.energyRate !== undefined
      ? { energyRate: (blockHash?: string) => inner.energyRate!(blockHash) }
      : {}),
  };
}

const ROLES: RegistryRole[] = ['keyRegistry', 'agentRegistry'];

const toReadV2 = (read: Omit<ReceiptRead, 'id'> & { id: string }, namespace?: string): ReceiptReadV2 => ({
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
  const baseEffectivePolicy = effectivePolicy(basePolicy, input.requirements.network);
  // The policy a receipt records. It is the effective policy, plus a pin when continuity applied.
  let policy: PolicyV2 = baseEffectivePolicy;
  const registry = input.registry ?? TESTNET_REGISTRY;
  const nowUnix = input.nowUnix ?? Math.floor(Date.now() / 1000);

  // Two rails. A payment on a ccd: network is a native Concordium sponsored transaction; anything else is an EVM payment.
  const nativeEvaluation = isCcdRequirements(input.requirements)
    ? evaluateCcdPayment(input.paymentPayload, input.requirements, {
        allowedNetworks: basePolicy.allowedNetworks,
        nowUnix,
      })
    : null;
  const evaluation =
    nativeEvaluation !== null
      ? null
      : await evaluatePayment(input.paymentPayload, input.requirements, { policy: basePolicy, nowUnix });
  // set once the sender's signature has verified against the account's keys at the pinned block: only then is there a payer
  let nativeSigned = false;
  // what the payment moves, as the owner mandate reads it
  const mandateTerms =
    nativeEvaluation !== null
      ? ccdMandateTerms(nativeEvaluation.payment)
      : evaluation?.payment.authorization != null
        ? {
            network: evaluation.payment.requirements.network,
            asset: evaluation.payment.requirements.asset,
            payTo: evaluation.payment.authorization.to,
            value: evaluation.payment.authorization.value,
          }
        : null;

  const assemble = (parts: {
    verdict: VerdictV2;
    chain: ReceiptBodyV2['chain'];
    reads: ReceiptReadV2[];
    decoded: ReceiptBodyV2['decoded'];
    pin: ReceiptBodyV2['pin'];
    matched: string | null;
    context?: ReceiptContext;
    nodeReads?: ReceiptNodeReadV2[];
    attachments?: ResolutionV2['attachments'];
  }): ResolutionV2 => {
    let payment: ReceiptBodyV2['payment'];
    let payer: ReceiptBodyV2['payer'];
    if (nativeEvaluation !== null) {
      payment = nativeEvaluation.payment;
      const sender = nativeEvaluation.payment.transaction?.sender;
      payer =
        nativeSigned && sender !== undefined
          ? { kind: 'ccd-account', address: sender, signature: 'verified' }
          : null;
    } else {
      const { payloadKind, ...paymentRest } = evaluation!.payment;
      payment = { ...paymentRest, payloadKind: 'evm-exact-eip3009', payloadForm: payloadKind };
      payer =
        evaluation!.recovered === null
          ? null
          : {
              kind: 'evm-key',
              publicKey: evaluation!.recovered.publicKey,
              address: evaluation!.recovered.address,
            };
    }
    const body: ReceiptBodyV2 = {
      type: 'allegedly-autonomous/receipt',
      kind: 'resolution',
      notice: 'Resolution receipt. Not proof of payment.',
      observedAtUnix: String(nowUnix),
      payment,
      payer,
      chain: parts.chain,
      binding: {
        keyType: nativeEvaluation !== null ? 'ccd-account' : BINDING_KEY_TYPE,
        accepted: policy.acceptNamespaces,
        matched: parts.matched,
      },
      reads: parts.reads,
      ...(parts.nodeReads ? { nodeReads: parts.nodeReads } : {}),
      decoded: parts.decoded,
      policy,
      policyHash: policyHash(policy),
      pin: parts.pin,
      verdict: parts.verdict,
      ...(parts.context ? { context: parts.context } : {}),
      ...(input.settle ? { settle: input.settle } : {}),
      ...(input.recorder
        ? {
            recorder: {
              address: input.recorder.address,
              ...(input.recorder.namespaces !== undefined && input.recorder.namespaces.length > 0
                ? { namespaces: [...input.recorder.namespaces] }
                : {}),
            },
          }
        : {}),
    };
    return { verdict: parts.verdict, body, ...(parts.attachments ? { attachments: parts.attachments } : {}) };
  };
  const noChain = (verdict: VerdictV2): ResolutionV2 =>
    assemble({ verdict, chain: null, reads: [], decoded: null, pin: { result: 'none' }, matched: null });

  if (nativeEvaluation !== null) {
    // refused before any chain read: the payment is not a payment this gate can take, or it names no agent
    const early = ccdPaymentVerdict(nativeEvaluation);
    if (early !== null) return noChain(early);
  } else if (evaluation!.verdict !== null || evaluation!.recovered === null) {
    return noChain(evaluation!.verdict ?? { decision: 'refuse', reason: 'signature_mismatch' });
  }
  // the EVM signer's key, or for a native payment the sender account (it has no public key to name, and none is read)
  const nativeTransaction = nativeEvaluation?.payment.transaction ?? null;
  const publicKey = evaluation?.recovered?.publicKey ?? '';
  const payerAddress = nativeTransaction?.sender ?? evaluation!.recovered!.address;

  let release: (() => void) | undefined;
  if (input.admission !== undefined) {
    let admission: Admission;
    try {
      admission = await input.admission({
        address: payerAddress,
        publicKey: nativeTransaction !== null ? payerAddress : publicKey,
      });
    } catch {
      // A broken admission check must never let a payment through to the chain unchecked.
      admission = { ok: false, detail: 'capacity' };
    }
    if (!admission.ok) {
      return noChain({ decision: 'refuse', reason: 'rate_limited', detail: admission.detail });
    }
    release = admission.release;
  }

  // One pass over the chain: pin a block, then read everything at that block hash. It may run again with a new pin.
  const readOnce = async (): Promise<ResolutionV2> => {
    // each pass starts from the policy it was given, so a pin from continuity on one pass never leaks into the next
    policy = baseEffectivePolicy;
    const session = input.reader.session?.();
    const reader = withModuleMemo(session ?? input.reader);
    const genesisHash = await reader.genesisHash();
    const block = input.block ?? (await reader.finalizedBlock());
    if (!block.finalized)
      throw new ChainReadError('block_unavailable', 'the reader returned a block that is not finalized');
    // with the cross-check on and a second node up, that node must report the same block
    await session?.confirmBlock(block);

    const chain = (extra: { untrustedModules?: UntrustedModule[] } = {}): ReceiptBodyV2['chain'] => ({
      network: `ccd:${genesisHash.slice(0, 32)}`,
      genesisHash,
      block: { hash: block.hash, height: block.height, slotTime: block.slotTime },
      keyRegistry: registry.keyRegistry,
      agentRegistry: registry.agentRegistry,
      ...(session ? { nodes: session.nodes() } : {}),
      ...extra,
    });

    // Which modules run the registries at this block. Nothing is read from a registry whose module is not trusted.
    const trusted = input.trustedModules ??
      networkByGenesis(genesisHash)?.trustedModules ?? { keyRegistry: [], agentRegistry: [] };
    const moduleRefs = await Promise.all(ROLES.map((role) => reader.moduleRefAt(registry[role], block.hash)));
    const untrusted: UntrustedModule[] = ROLES.flatMap((role, i) =>
      isTrustedModule(trusted, role, moduleRefs[i] as string)
        ? []
        : [{ registry: role, moduleRef: moduleRefs[i] as string }],
    );
    if (untrusted.length > 0 && policy.modules !== 'record') {
      return assemble({
        verdict: { decision: 'refuse', reason: 'module_untrusted', detail: untrusted[0] as UntrustedModule },
        chain: chain(),
        reads: [],
        decoded: null,
        pin: { result: 'none' },
        matched: null,
      });
    }

    let nodeReads: ReceiptNodeReadV2[] | undefined;
    let views: NamespaceView[] = [];
    let reads: ReceiptReadV2[];
    let nativeDecision: DecisionV2 | undefined;
    if (nativeTransaction !== null) {
      // THE NATIVE RAIL. First the signature: the sender's signature must verify against the keys the node holds for the sender
      // account at the pinned block (never keys the payment brings). It is checked before anything else is read about the
      // agent, and long before the facilitator is asked to submit anything.
      if (reader.accountKeys === undefined)
        throw new ChainReadError('unexpected_shape', 'this node reader cannot read account keys');
      const keys = await reader.accountKeys(nativeTransaction.sender, block.hash);
      nodeReads = [
        {
          id: 'accountKeys',
          blockHash: block.hash,
          account: nativeTransaction.sender,
          responseSha256: canonicalHash(keys),
        },
      ];
      nativeSigned = await verifyCcdSenderSignature(nativeTransaction, keys);
      if (!nativeSigned) {
        return assemble({
          verdict: { decision: 'refuse', reason: 'signature_mismatch' },
          chain: chain(untrusted.length > 0 ? { untrustedModules: untrusted } : {}),
          reads: [],
          decoded: null,
          pin: { result: 'none' },
          matched: null,
          nodeReads,
        });
      }
      // then the agent the payment names and, for an Active one, its registered wallet. No key is bound on this rail and none is
      // looked up or invented: what ties the payer to the agent is that the sender is the agent's registered wallet.
      const token = nativeEvaluation!.payment.tokenClaim!;
      const agent = await readAgentOfExt(reader, registry, token, block.hash);
      reads = [toReadV2(agent.read, CCD_ACCOUNT_NAMESPACE)];
      let wallet: string | null | undefined;
      if (agent.record?.status === 'Active') {
        const read = await readAgentWallet(reader, registry, agent.record.tokenId, block.hash);
        reads.push(toReadV2(read.read));
        wallet = read.record.wallet;
      }
      nativeDecision = decideNative({
        agent: agent.record,
        wallet,
        sender: nativeTransaction.sender,
        policy,
      });
    } else {
      // every accepted namespace, both reads, at the one pinned block
      const perNamespace = await Promise.all(
        policy.acceptNamespaces.map(async (namespace) => {
          const [owner, agent] = await Promise.all([
            readOwnerOfKey(reader, registry, publicKey, block.hash, namespace),
            readAgentByExternalReferenceExt(reader, registry, publicKey, block.hash, namespace),
          ]);
          return { namespace, owner, agent };
        }),
      );
      views = perNamespace.map((p) => ({
        namespace: p.namespace,
        key: p.owner.record,
        agent: p.agent.record,
      }));
      reads = perNamespace.flatMap((p) => [
        toReadV2(p.owner.read, p.namespace),
        toReadV2(p.agent.read, p.namespace),
      ]);
    }
    let decision = nativeDecision ?? decideV2({ views, policy });

    // Continuity. A signer with no pin of its own that is accepted on a token an earlier signer was pinned to continues
    // that relationship, if the owner is the same. The lookup result goes into the policy's pin, so that the receipt says
    // what was checked and a replay reaches the same result from the receipt alone. A pin for another owner refuses
    // pin_mismatch through the ordinary owner check, so continuity never crosses owners. The lookup is never allowed to
    // fail open: if it throws, the resolution fails.
    const selectedNow = decision.decoded.selected;
    if (
      nativeTransaction === null &&
      decision.verdict.decision === 'accept' &&
      selectedNow !== null &&
      selectedNow.keyOwner !== undefined &&
      policy.pin === undefined &&
      input.continuity
    ) {
      const found = await input.continuity({ tokenId: selectedNow.tokenId, keyOwner: selectedNow.keyOwner });
      if (found !== undefined) {
        policy = {
          ...baseEffectivePolicy,
          pin: {
            expectedOwner: found.owner,
            ...(found.owner === selectedNow.keyOwner ? { continuedFrom: found.previousSigner } : {}),
          },
        };
        decision = decideV2({ views, policy });
      }
    }

    // The owner mandate. Read only after everything else accepted, for the selected agent, at the pinned block.
    let verdict = decision.verdict;
    let decoded = decision.decoded;
    const selectedAgent = decoded.selected;

    // A native payment of a protocol-level token must be written in the decimals the token has at the pinned block (the sender
    // signed an amount in the token's smallest unit, and the amount only means what the seller priced if the decimals agree).
    // Read only for an agent that was otherwise accepted, after the signature that makes the payer a payer.
    if (nativeTransaction?.kind === 'plt' && verdict.decision === 'accept') {
      if (reader.tokenInfo === undefined)
        throw new ChainReadError('unexpected_shape', 'this node reader cannot read token information');
      const info = await reader.tokenInfo(nativeTransaction.asset, block.hash);
      nodeReads = [
        ...(nodeReads ?? []),
        {
          id: 'tokenInfo',
          blockHash: block.hash,
          tokenId: nativeTransaction.asset,
          responseSha256: canonicalHash(info),
        },
      ];
      const invalid = tokenInvalidOf(nativeTransaction, info);
      if (invalid !== null) verdict = { decision: 'refuse', reason: 'token_invalid', detail: invalid };
    }

    if (
      verdict.decision === 'accept' &&
      selectedAgent !== null &&
      policy.mandate !== undefined &&
      policy.mandate !== 'off' &&
      mandateTerms !== null
    ) {
      const metadata = await readMetadata(reader, registry, selectedAgent.tokenId, MANDATE_KEY, block.hash);
      reads.push({ kind: 'contract', ...metadata.read });
      const applied = applyMandate({
        verdict,
        decoded,
        policy: policy.mandate,
        valueHex: metadata.record.valueHex,
        // the clock is the pinned block's, never the local one
        slotUnix: Math.floor(Date.parse(block.slotTime) / 1000),
        agentOwner: selectedOwner(selectedAgent),
        payment: mandateTerms,
      });
      verdict = applied.verdict;
      decoded = applied.decoded;
    }

    // The owner attestation. Read only after everything else accepted (a payment the gate already refuses costs no
    // attestation read), for the selected agent, at the pinned block, and judged by the pinned block's slot time.
    let attachments: ResolutionV2['attachments'];
    if (
      verdict.decision === 'accept' &&
      selectedAgent !== null &&
      policy.attestation !== undefined &&
      policy.attestationRequirement !== undefined
    ) {
      const anchor = await readMetadata(reader, registry, selectedAgent.tokenId, ATTESTATION_KEY, block.hash);
      reads.push({ kind: 'contract', ...anchor.read, key: ATTESTATION_KEY });
      // The payment names the presentation by hash and the seller keeps it (see presentationRefOf). A name with no upload
      // behind it, a lookup that fails, and a stored value that does not hash to its name are all "no attestation".
      const ref = presentationRefOf(input.paymentPayload, ACCOUNTABILITY_EXTENSION_KEY);
      let presentation: unknown | null = null;
      if (ref !== null && input.presentations !== undefined) {
        try {
          const found = await input.presentations(ref);
          if (found !== null && found !== undefined && presentationSha256(found) === ref)
            presentation = found;
        } catch {
          presentation = null;
        }
      }
      const network = networkByGenesis(genesisHash);
      if (network === undefined)
        throw new ChainReadError(
          'unexpected_shape',
          'an attestation can only be checked on a network this software knows',
        );
      const requirement = fromWireRequirement(policy.attestationRequirement);
      if (!requirement.ok)
        throw new ChainReadError('unexpected_shape', 'the recorded attestation requirement is not usable');
      const checked = await checkAttestation({
        reader,
        presentation,
        anchor: anchorText(anchor.record.valueHex),
        requirement: requirement.requirement,
        tokenAddress: badgeShort(registry, selectedAgent.tokenId),
        owner: selectedOwner(selectedAgent),
        block,
        network: network === NETWORK_CONFIGS.mainnet ? 'Mainnet' : 'Testnet',
      });
      if (checked.nodeReads.length > 0) nodeReads = [...(nodeReads ?? []), ...checked.nodeReads];
      // the presentation goes beside the receipt, not in it: the body holds its hash. One that is too large is dropped.
      if (presentation !== null && checked.decoded.presentationSha256 !== null)
        attachments = { attestationPresentation: presentation };
      const applied = applyAttestation({
        verdict,
        decoded,
        mode: policy.attestation,
        attestation: checked.decoded,
      });
      verdict = applied.verdict;
      decoded = applied.decoded;
    }

    let context: ReceiptContext | undefined;
    // (a native payment names its own token, which its first read already recorded: there is no context to add)
    const knownToken =
      nativeTransaction !== null ? undefined : (policy.pin?.expectedToken ?? input.priorToken);
    if (decision.verdict.decision === 'refuse' && knownToken !== undefined) {
      try {
        const prior = await readAgentOf(reader, registry, knownToken, block.hash);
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
      verdict,
      // with policy.modules "record", an accepted resolution on an untrusted module says so
      chain: chain(untrusted.length > 0 ? { untrustedModules: untrusted } : {}),
      reads,
      decoded,
      pin: decision.pin,
      matched: decoded.selected?.namespace ?? null,
      ...(context ? { context } : {}),
      ...(nodeReads ? { nodeReads } : {}),
      ...(attachments ? { attachments } : {}),
    });
  };

  // A caller that supplied the block has pinned it already. Otherwise a node that lacks the pinned block (a failover
  // node a little behind, or a block the first node has since dropped from view) means pinning again and reading
  // everything again, never mixing reads from two blocks.
  const maxPins = input.block === undefined ? 3 : 1;
  try {
    for (let pins = 1; ; pins++) {
      try {
        return await readOnce();
      } catch (error) {
        if (error instanceof CrossCheckError) {
          return noChain({
            decision: 'refuse',
            reason: 'chain_read_failed',
            detail: {
              kind: 'crosscheck_disagreement',
              endpoints: error.endpoints,
              pinned: error.pinned,
              reported: error.reported,
            },
          });
        }
        const again = error instanceof ChainReadError && error.kind === 'block_unavailable' && pins < maxPins;
        if (!again)
          return noChain({
            decision: 'refuse',
            reason: 'chain_read_failed',
            detail: classifyChainError(error),
          });
      }
    }
  } finally {
    release?.();
  }
}
