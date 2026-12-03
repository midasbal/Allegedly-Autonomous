import { ATTESTATION_KEY, anchorText, applyAttestation, fromWireRequirement } from './attestation.js';
import { checkAttestation } from './attestation-sdk.js';
import { badgeShort } from './token-address.js';
import { canonicalHash, canonicalJson } from './canonical-json.js';
import { ACCOUNTABILITY_EXTENSION_KEY } from './extension-key.js';
import { CCD_ACCOUNT_NAMESPACE, isNamespace } from './namespaces.js';
import {
  ccdMandateTerms,
  tokenInvalidOf,
  ccdPaymentVerdict,
  ccdSignableJson,
  evaluateCcdPayment,
  verifyCcdSenderSignature,
  type ReceiptCcdPaymentV2,
} from './native-ccd.js';
import { ChainReadError } from './chain/pacer.js';
import type { ChainReader } from './chain/reader.js';
import {
  decideNative,
  decideV2,
  referenceOwnerV2,
  type DecisionV2,
  type NamespaceView,
} from './decide-v2.js';
import { MANDATE_KEY, applyMandate } from './mandate.js';
import {
  NETWORK_CONFIGS,
  isTrustedModule,
  networkByGenesis,
  type RegistryRole,
  type TrustedModules,
} from './networks.js';
import { evaluatePayment } from './payment.js';
import { policyHash } from './policy.js';
import { receiptId, recoverRecorderPublicKey, verifyRecorderSignature } from './receipt.js';
import type { ReplayCheck, ReplayOptions, ReplayReport } from './replay.js';
import { classifyContext } from './resolver.js';
import {
  READ_TARGETS,
  TESTNET_REGISTRY,
  expectedParameterJson,
  parseAgentRecord,
  parseAgentRecordExt,
  parseAgentWallet,
  parseKeyRecord,
  readAgentByExternalReferenceExt,
  readOwnerOfKey,
  parseMetadataRecord,
  type ReadIdV2,
} from './registry.js';
import type { ContractId, ReceiptPayment, RegistryAddresses, Settlement, X402Requirements } from './types.js';
import {
  REPLAYABLE_READ_IDS,
  selectedOwner,
  type ReceiptBodyV2,
  type ReceiptEvmPaymentV2,
  type ReceiptReadV2,
  type ReceiptV2,
  type VerdictV2,
} from './types-v2.js';

type Add = (name: string, result: ReplayCheck['result'], detail: string) => void;
const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
const PAYMENT_LEVEL_REASONS = new Set(['precheck_failed', 'unsupported_signature', 'signature_mismatch']);
/** A native payment is judged before the chain on its shape and on naming an agent. Its signature is checked against the chain. */
const NATIVE_PAYMENT_LEVEL_REASONS = new Set(['precheck_failed', 'token_claim_missing']);
const isReplayable = (id: string): id is ReadIdV2 => (REPLAYABLE_READ_IDS as readonly string[]).includes(id);

/** The v1-shaped payment that evaluatePayment produces, rebuilt from a v2 EVM payment. */
function toV1Payment(p: ReceiptEvmPaymentV2): ReceiptPayment {
  const { payloadKind: _kind, payloadForm, ...rest } = p;
  return { ...rest, payloadKind: payloadForm };
}

/** The payment payload a native receipt's payment was read from, rebuilt from what the receipt records of it. */
export function reconstructCcdPayload(p: ReceiptCcdPaymentV2): unknown {
  return {
    x402Version: 2,
    ...(p.accepted === null
      ? {}
      : { accepted: Object.fromEntries(Object.entries(p.accepted).filter(([, value]) => value !== null)) }),
    payload: p.transaction === null ? {} : { signedTransaction: ccdSignableJson(p.transaction) },
    ...(p.tokenClaim === null
      ? {}
      : { extensions: { [ACCOUNTABILITY_EXTENSION_KEY]: { agentToken: p.tokenClaim } } }),
  };
}

export function reconstructCcdRequirements(p: ReceiptCcdPaymentV2): X402Requirements {
  const r = p.requirements;
  return {
    scheme: r.scheme,
    network: r.network,
    asset: r.asset,
    amount: r.amount,
    payTo: r.payTo,
    ...(r.maxTimeoutSeconds === null ? {} : { maxTimeoutSeconds: Number(r.maxTimeoutSeconds) }),
    extra: r.feePayer === null ? {} : { feePayer: r.feePayer },
  };
}

function reconstructRequirements(p: ReceiptPayment): X402Requirements {
  const r = p.requirements;
  return {
    scheme: r.scheme,
    network: r.network,
    asset: r.asset,
    amount: r.amount,
    payTo: r.payTo,
    extra: {
      assetTransferMethod: r.assetTransferMethod,
      ...(r.domain ? { name: r.domain.name, version: r.domain.version } : {}),
    },
  };
}

function reconstructPayload(p: ReceiptPayment): unknown {
  const accepted =
    p.accepted === null
      ? {}
      : { accepted: Object.fromEntries(Object.entries(p.accepted).filter(([, value]) => value !== null)) };
  switch (p.payloadKind) {
    case 'eip3009':
      return {
        x402Version: 2,
        ...accepted,
        payload: { authorization: p.authorization, signature: p.signature },
      };
    case 'permit2':
      return {
        x402Version: 2,
        ...accepted,
        payload: { permit2Authorization: {}, ...(p.signature ? { signature: p.signature } : {}) },
      };
    case 'malformed':
      return { x402Version: 2, ...accepted, payload: {} };
  }
}

const errorText = (error: unknown): string =>
  error instanceof ChainReadError
    ? `${error.kind}: ${error.message}`
    : error instanceof Error
      ? error.message
      : String(error);

export async function replayValidatedV2(receipt: ReceiptV2, options: ReplayOptions): Promise<ReplayReport> {
  const checks: ReplayCheck[] = [];
  const add: Add = (name, result, detail) => void checks.push({ name, result, detail });
  const body = receipt.body;
  const native = body.payment.payloadKind === 'ccd-exact-sponsored-v1' ? body.payment : null;

  // 1. integrity
  const id = receiptId(body);
  add(
    'receipt.id',
    id === receipt.id ? 'pass' : 'fail',
    id === receipt.id ? 'id matches the canonical body' : `computed ${id}`,
  );
  const hash = policyHash(body.policy);
  add(
    'policy.hash',
    hash === body.policyHash ? 'pass' : 'fail',
    hash === body.policyHash ? 'policy hash matches' : `computed ${hash}`,
  );

  // 2. the payment: prechecks, then for an EVM payment the signature rule, digest and key recovery, and for a native payment
  // the strict decoding of its transaction (its signature is checked against the chain, below)
  let recoveredPublicKey: string | undefined;
  let paymentLevel: boolean;
  let paymentVerdictOk: boolean;
  let reproducedVerdict: unknown;
  if (native !== null) {
    const evaluated = evaluateCcdPayment(reconstructCcdPayload(native), reconstructCcdRequirements(native), {
      allowedNetworks: body.policy.allowedNetworks,
      nowUnix: Number(body.observedAtUnix),
    });
    const snapshotOk = same(evaluated.payment, native);
    add(
      'payment.snapshot',
      snapshotOk ? 'pass' : 'fail',
      snapshotOk
        ? 'the recorded native payment reproduces from the transaction it records'
        : 'the recorded native payment does not reproduce',
    );
    // the payer is recorded only when the sender's signature verified; chain replay checks that. Here: it can only be the sender.
    const payerOk =
      body.payer === null ||
      (body.payer.kind === 'ccd-account' &&
        body.payer.signature === 'verified' &&
        body.payer.address === native.transaction?.sender);
    add(
      'payment.signer',
      payerOk ? 'pass' : 'fail',
      payerOk ? 'the payer, if any, is the transaction sender' : 'the payer is not the transaction sender',
    );
    reproducedVerdict = ccdPaymentVerdict(evaluated);
    paymentLevel = NATIVE_PAYMENT_LEVEL_REASONS.has(body.verdict.reason);
    paymentVerdictOk = paymentLevel ? same(reproducedVerdict, body.verdict) : reproducedVerdict === null;
  } else {
    const v1Payment = toV1Payment(body.payment as ReceiptEvmPaymentV2);
    const evaluation = await evaluatePayment(
      reconstructPayload(v1Payment),
      reconstructRequirements(v1Payment),
      {
        policy: body.policy,
        nowUnix: Number(body.observedAtUnix),
      },
    );
    recoveredPublicKey = evaluation.recovered?.publicKey;
    const snapshotOk = same(evaluation.payment, v1Payment);
    add(
      'payment.snapshot',
      snapshotOk ? 'pass' : 'fail',
      snapshotOk
        ? 'the recorded payment reproduces, including the EIP-712 digest'
        : 'the recorded payment does not reproduce',
    );
    const payerOk = same(
      evaluation.recovered === null ? null : { kind: 'evm-key', ...evaluation.recovered },
      body.payer,
    );
    add(
      'payment.signer',
      payerOk ? 'pass' : 'fail',
      payerOk ? 'the recovered key and address match' : 'the recovered key differs from the receipt',
    );
    reproducedVerdict = evaluation.verdict;
    paymentLevel = PAYMENT_LEVEL_REASONS.has(body.verdict.reason);
    paymentVerdictOk = paymentLevel ? same(evaluation.verdict, body.verdict) : evaluation.verdict === null;
  }
  add(
    'payment.verdict',
    paymentVerdictOk ? 'pass' : 'fail',
    paymentVerdictOk
      ? 'the payment-level outcome reproduces'
      : `re-evaluation gave ${JSON.stringify(reproducedVerdict)}`,
  );
  const expectedAccepted = body.policy.acceptNamespaces;
  add(
    'binding.accepted',
    same(body.binding.accepted, expectedAccepted) ? 'pass' : 'fail',
    same(body.binding.accepted, expectedAccepted)
      ? `the accepted namespaces are those of the policy: ${expectedAccepted.join(', ')}`
      : 'binding.accepted differs from policy.acceptNamespaces',
  );

  // 3. the chain
  if (body.chain === null) {
    if (body.verdict.reason === 'chain_read_failed') {
      add('chain', 'skip', 'the receipt records a chain read failure, so there are no reads to replay');
    } else if (paymentLevel) {
      add('chain', 'skip', 'the payment was refused before any chain read');
    } else if (body.verdict.reason === 'rate_limited') {
      add(
        'chain',
        'skip',
        'the seller throttled the request before any chain read; the verdict is a seller decision',
      );
    } else {
      add('chain', 'fail', 'the verdict needs chain reads but the receipt records none');
    }
  } else {
    const named = { keyRegistry: body.chain.keyRegistry, agentRegistry: body.chain.agentRegistry };
    const trusted = options.trustedRegistry ?? TESTNET_REGISTRY;
    add(
      'chain.registry',
      same(named, trusted) ? 'pass' : 'warn',
      same(named, trusted)
        ? 'the receipt reads the registry contracts this verifier trusts'
        : 'the receipt reads registry contracts this verifier does not trust, so its verdict only holds for those contracts',
    );
    await replayChainV2(
      body,
      recoveredPublicKey,
      options.reader,
      add,
      options.trustedModules,
      receipt.attachments,
      native,
    );
  }

  // 4. the recorder
  const signature = await verifyRecorderSignature(receipt);
  add('recorder.signature', signature.present ? (signature.ok ? 'pass' : 'fail') : 'skip', signature.detail);
  if (options.recorderAccountability !== false) {
    await replayRecorderAccountabilityV2(
      receipt,
      signature.present && signature.ok,
      options.reader,
      add,
      options.trustedRegistry ?? TESTNET_REGISTRY,
    );
  }

  // 5. the settlement addendum (outside the hashed body)
  if (receipt.settlement === undefined) {
    add('settlement', 'skip', 'no settlement addendum');
  } else if (native !== null) {
    await replayNativeSettlement(native, receipt.settlement, options.reader, add);
  } else if (options.settlementChecker === undefined) {
    add('settlement', 'skip', 'no EVM endpoint was supplied to confirm the settlement transaction');
  } else if ((body.payment as ReceiptEvmPaymentV2).authorization === null) {
    add('settlement', 'fail', 'the receipt holds no authorization to match against the settlement');
  } else {
    const evmPayment = body.payment as ReceiptEvmPaymentV2;
    const result = await options.settlementChecker(receipt.settlement, {
      asset: evmPayment.requirements.asset,
      from: evmPayment.authorization!.from,
      nonce: evmPayment.authorization!.nonce,
    });
    add('settlement', result.ok ? 'pass' : 'fail', result.detail);
  }

  return { receiptId: receipt.id, ok: checks.every((c) => c.result !== 'fail'), checks };
}

/**
 * The settlement of a native payment: the transaction the settlement names is read from the node (it is after the pinned
 * block, so by hash and not at a block), and it must be finalized and successful, and be the payment the receipt records: the
 * sender, the recipient, the amount, the asset, and the sponsor. It is the one place a replay learns that the sponsor was paid.
 */
async function replayNativeSettlement(
  native: ReceiptCcdPaymentV2,
  settlement: Settlement,
  reader: ChainReader,
  add: Add,
): Promise<void> {
  const transaction = native.transaction;
  if (transaction === null) return add('settlement', 'fail', 'the receipt holds no transaction to match');
  if (settlement.network !== native.requirements.network)
    return add('settlement', 'fail', 'the settlement names another network than the payment');
  if (reader.transactionByHash === undefined)
    return add(
      'settlement',
      'skip',
      'this reader cannot read a transaction, so the settlement was not checked',
    );
  try {
    const found = await reader.transactionByHash(settlement.transactionHash.replace(/^0x/, ''));
    if (found === null) return add('settlement', 'fail', 'the node does not know the settlement transaction');
    const problems: string[] = [];
    if (!found.finalized) problems.push('it is not finalized');
    if (!found.success) problems.push('it was rejected');
    if (found.sender !== transaction.sender) problems.push('its sender is not the payer');
    if (found.recipient !== transaction.toAddress) problems.push('its recipient is not the one paid');
    if (found.amount !== transaction.amount) problems.push('its amount is not the one paid');
    if (found.asset !== transaction.asset) problems.push('its asset is not the one paid');
    if (found.sponsor !== transaction.sponsor) problems.push('its sponsor is not the recorded fee payer');
    add(
      'settlement',
      problems.length === 0 ? 'pass' : 'fail',
      problems.length === 0
        ? `the transaction is finalized in block ${found.blockHash}: ${found.sender} paid ${found.amount} ${found.asset} to ${found.recipient}, sponsored by ${found.sponsor}, fee ${found.cost} microCCD`
        : `the settlement transaction does not match the payment: ${problems.join('; ')}`,
    );
  } catch (error) {
    add('settlement', 'fail', `could not read the settlement transaction: ${errorText(error)}`);
  }
}

async function replayRecorderAccountabilityV2(
  receipt: ReceiptV2,
  signatureOk: boolean,
  reader: ChainReader,
  add: Add,
  trusted: RegistryAddresses,
): Promise<void> {
  const name = 'recorder.accountable';
  const chain = receipt.body.chain;
  if (receipt.recorderSignature === undefined) return add(name, 'skip', 'the receipt is not signed');
  if (!signatureOk)
    return add(name, 'skip', 'the recorder signature did not verify, so there is no key to resolve');
  if (chain === null) return add(name, 'skip', 'the receipt pins no block to resolve the recorder at');
  if (!same({ keyRegistry: chain.keyRegistry, agentRegistry: chain.agentRegistry }, trusted)) {
    return add(
      name,
      'warn',
      'the receipt names registry contracts this verifier does not trust, so the recorder was not resolved',
    );
  }
  const publicKey = await recoverRecorderPublicKey(receipt);
  if (publicKey === null) return add(name, 'fail', 'the recorder key could not be recovered');
  const registry: RegistryAddresses = { keyRegistry: chain.keyRegistry, agentRegistry: chain.agentRegistry };
  // The recorder is a secp256k1 key: it is resolved in the EVM namespaces it declares, not in the payment's own namespaces
  // (a native payment's is `ccd-account`, where such a key is never bound). A receipt from before the declaration falls back
  // to the payment's namespaces that an EVM key can be bound under, and says so when there is none.
  const declared = receipt.body.recorder?.namespaces;
  const namespaces = declared ?? receipt.body.binding.accepted.filter((namespace) => isNamespace(namespace));
  if (namespaces.length === 0) {
    return add(
      name,
      'warn',
      'the receipt does not say in which namespace its recorder key is bound, and the payment names no namespace an EVM key can be bound under, so the recorder was not resolved',
    );
  }
  try {
    const views: NamespaceView[] = await Promise.all(
      namespaces.map(async (namespace) => {
        const [owner, agent] = await Promise.all([
          readOwnerOfKey(reader, registry, publicKey, chain.block.hash, namespace),
          readAgentByExternalReferenceExt(reader, registry, publicKey, chain.block.hash, namespace),
        ]);
        return { namespace, key: owner.record, agent: agent.record };
      }),
    );
    const decision = decideV2({ views, policy: {} });
    if (decision.verdict.decision === 'accept') {
      add(
        name,
        'pass',
        `the recorder key is bound to an active agent (token ${decision.decoded.selected?.tokenId}) owned by ${decision.decoded.selected?.keyOwner} at block height ${chain.block.height}, under ${decision.decoded.selected?.namespace}`,
      );
    } else {
      add(
        name,
        'warn',
        `the recorder key was not an accountable agent at block height ${chain.block.height}: ${decision.verdict.reason}`,
      );
    }
  } catch (error) {
    add(name, 'fail', `could not resolve the recorder key: ${errorText(error)}`);
  }
}

async function replayChainV2(
  body: ReceiptBodyV2,
  publicKey: string | undefined,
  reader: ChainReader,
  add: Add,
  trustedOverride?: TrustedModules,
  attachments?: ReceiptV2['attachments'],
  native: ReceiptCcdPaymentV2 | null = null,
): Promise<void> {
  const chain = body.chain!;
  const registry: RegistryAddresses = { keyRegistry: chain.keyRegistry, agentRegistry: chain.agentRegistry };
  const attempt = async (name: string, fn: () => Promise<{ ok: boolean; detail: string }>): Promise<void> => {
    try {
      const { ok, detail } = await fn();
      add(name, ok ? 'pass' : 'fail', detail);
    } catch (error) {
      add(name, 'fail', `could not read the node: ${errorText(error)}`);
    }
  };

  await attempt('chain.genesis', async () => {
    const genesis = await reader.genesisHash();
    const ok = genesis === chain.genesisHash && chain.network === `ccd:${genesis.slice(0, 32)}`;
    return { ok, detail: ok ? 'genesis hash and network id match' : `the node reports genesis ${genesis}` };
  });
  await attempt('chain.block', async () => {
    const info = await reader.blockInfo(chain.block.hash);
    const ok = info.finalized && info.height === chain.block.height && info.slotTime === chain.block.slotTime;
    return {
      ok,
      detail: ok
        ? 'the block is finalized and its height and slot time match'
        : `finalized=${info.finalized} height=${info.height} slotTime=${info.slotTime}`,
    };
  });

  // Where the reads came from is informational. It is in the hashed body but it is not an input to the verdict.
  if (chain.nodes !== undefined) {
    add(
      'chain.nodes',
      'skip',
      `informational, not used for the verdict: ${chain.nodes
        .map(
          (n) =>
            `${n.role} ${n.endpoint} (${n.transport})${n.agreed === undefined ? '' : n.agreed ? ', agreed' : ', disagreed'}`,
        )
        .join('; ')}`,
    );
  }

  // The modules the registries ran. A module outside this verifier's trusted set is a warning: replay still checks
  // every read byte for byte, so the data is right, but the code that produced it is not one this verifier has reviewed.
  const trusted: TrustedModules = trustedOverride ??
    networkByGenesis(chain.genesisHash)?.trustedModules ?? { keyRegistry: [], agentRegistry: [] };
  const roleOf = (contract: ContractId): RegistryRole | undefined =>
    same(contract, registry.keyRegistry)
      ? 'keyRegistry'
      : same(contract, registry.agentRegistry)
        ? 'agentRegistry'
        : undefined;
  const seen = new Map<string, { role: RegistryRole; moduleRef: string }>();
  for (const read of body.reads) {
    const role = roleOf(read.contract);
    if (role !== undefined) seen.set(`${role}:${read.moduleRef}`, { role, moduleRef: read.moduleRef });
  }
  if (body.verdict.reason === 'module_untrusted') {
    const claimed = body.verdict.detail;
    seen.set(`${claimed.registry}:${claimed.moduleRef}`, {
      role: claimed.registry,
      moduleRef: claimed.moduleRef,
    });
    await attempt('module.ref', async () => {
      const moduleRef = await reader.moduleRefAt(registry[claimed.registry], chain.block.hash);
      return {
        ok: moduleRef === claimed.moduleRef,
        detail:
          moduleRef === claimed.moduleRef
            ? `the ${claimed.registry} ran module ${moduleRef} at the pinned block, as the refusal says`
            : `the ${claimed.registry} ran module ${moduleRef}, not the ${claimed.moduleRef} the refusal names`,
      };
    });
  }
  const outside = [...seen.values()].filter((m) => !isTrustedModule(trusted, m.role, m.moduleRef));
  add(
    'modules.trusted',
    outside.length === 0 ? 'pass' : 'warn',
    outside.length === 0
      ? "every module the receipt reads is in this verifier's trusted set"
      : `not in this verifier's trusted set: ${outside.map((m) => `${m.role} ${m.moduleRef}`).join('; ')}. The reads were still checked byte for byte`,
  );
  if (body.verdict.reason === 'module_untrusted') {
    add('reads.coverage', 'skip', 'no registry was read: the gate refused the module before any read');
    add(
      'verdict.reevaluated',
      'skip',
      "the refusal depends on the gate's trusted module set, which a receipt does not record; modules.trusted shows this verifier's own view",
    );
    return;
  }

  const label = (read: ReceiptReadV2): string =>
    `read.${read.id}${read.namespace !== undefined ? `[${read.namespace}]` : ''}`;
  const replayable: ReceiptReadV2[] = [];
  for (const read of body.reads) {
    if (!isReplayable(read.id)) {
      add(label(read), 'skip', `the read id ${read.id} is not one this verifier replays`);
      continue;
    }
    replayable.push(read);
  }

  for (const read of replayable) {
    const readId = read.id as ReadIdV2;
    const target = READ_TARGETS[readId];
    const name = label(read);
    // the token an agent read is about: the context token for agentOf, the selected agent for the mandate's getMetadata
    // (for a native payment the agent the reads are about is the one the payment names)
    const token =
      readId === 'agentOf'
        ? native !== null
          ? (native.tokenClaim ?? undefined)
          : body.context?.token
        : readId === 'getAgentWallet'
          ? (native?.tokenClaim ?? undefined)
          : readId === 'getMetadata'
            ? body.decoded?.selected?.tokenId
            : undefined;
    const aboutKey = readId === 'ownerOfKey' || readId === 'agentByExternalReference';
    await attempt(`${name}.target`, async () => {
      const expected = registry[target.which];
      const ok =
        read.kind === 'contract' &&
        same(read.contract, expected) &&
        read.contractName === target.contractName &&
        read.entrypoint === target.entrypoint;
      return {
        ok,
        detail: ok
          ? 'the read targets the registry entrypoint the receipt names'
          : "the read does not target the receipt's own registry entrypoint",
      };
    });
    await attempt(`${name}.module`, async () => {
      const moduleRef = await reader.moduleRefAt(read.contract, chain.block.hash);
      return {
        ok: moduleRef === read.moduleRef,
        detail:
          moduleRef === read.moduleRef ? 'module reference matches' : `the instance ran module ${moduleRef}`,
      };
    });
    await attempt(`${name}.parameter`, async () => {
      if (aboutKey && publicKey === undefined)
        return { ok: false, detail: 'no recovered key to rebuild the parameter from' };
      if (aboutKey && read.namespace === undefined)
        return { ok: false, detail: 'the read names no namespace to rebuild the parameter from' };
      if (!aboutKey && token === undefined)
        return { ok: false, detail: 'the receipt has no token to rebuild the parameter from for this read' };
      const json = expectedParameterJson(readId, {
        registry,
        ...(publicKey !== undefined ? { publicKey } : {}),
        ...(token !== undefined ? { token } : {}),
        ...(read.namespace !== undefined ? { namespace: read.namespace } : {}),
        // a metadata read names its key; one that does not is the mandate's, as every read made before attestations was
        ...(readId === 'getMetadata' ? { key: read.key ?? MANDATE_KEY } : {}),
      });
      const hex = await reader.encodeParameter({
        moduleRef: read.moduleRef,
        contractName: target.contractName,
        entrypoint: target.entrypoint,
        blockHash: chain.block.hash,
        json,
      });
      return {
        ok: hex === read.parameterHex,
        detail:
          hex === read.parameterHex
            ? 'the read was about the recovered key (or the token, and for a metadata read the mandate key)'
            : `rebuilt parameter is ${hex}`,
      };
    });
    await attempt(`${name}.return`, async () => {
      const returnHex = await reader.invoke({
        contract: read.contract,
        contractName: target.contractName,
        entrypoint: target.entrypoint,
        parameterHex: read.parameterHex,
        blockHash: chain.block.hash,
      });
      return {
        ok: returnHex === read.returnHex,
        detail:
          returnHex === read.returnHex
            ? 'return bytes are identical'
            : 'return bytes differ from the receipt',
      };
    });
  }

  // the node reads of an attestation check: each is made again at the block it names, and its response hash compared
  for (const nodeRead of body.nodeReads ?? []) {
    const name = `nodeRead.${nodeRead.id}`;
    await attempt(name, async () => {
      if (nodeRead.id !== 'blockInfo' && nodeRead.blockHash !== chain.block.hash)
        return { ok: false, detail: 'the read is not at the pinned block' };
      let response: unknown;
      if (nodeRead.id === 'accountByCredId') {
        if (reader.accountByCredId === undefined || nodeRead.credId === undefined)
          return { ok: false, detail: 'this reader cannot read account credentials' };
        response = await reader.accountByCredId(nodeRead.credId, nodeRead.blockHash);
      } else if (nodeRead.id === 'cryptographicParameters') {
        if (reader.cryptographicParameters === undefined)
          return { ok: false, detail: 'this reader cannot read cryptographic parameters' };
        response = await reader.cryptographicParameters(nodeRead.blockHash);
      } else if (nodeRead.id === 'accountKeys') {
        if (reader.accountKeys === undefined || nodeRead.account === undefined)
          return { ok: false, detail: 'this reader cannot read account keys' };
        response = await reader.accountKeys(nodeRead.account, nodeRead.blockHash);
      } else if (nodeRead.id === 'tokenInfo') {
        if (reader.tokenInfo === undefined || nodeRead.tokenId === undefined)
          return { ok: false, detail: 'this reader cannot read token information' };
        response = await reader.tokenInfo(nodeRead.tokenId, nodeRead.blockHash);
      } else {
        try {
          const info = await reader.blockInfo(nodeRead.blockHash);
          response = {
            hash: info.hash,
            height: info.height,
            slotTime: info.slotTime,
            finalized: info.finalized,
          };
        } catch (error) {
          if (!(error instanceof ChainReadError) || error.kind !== 'block_unavailable') throw error;
          response = null;
        }
      }
      const ok = canonicalHash(response) === nodeRead.responseSha256;
      return { ok, detail: ok ? 'the response hashes the same' : 'the response differs from the receipt' };
    });
  }

  // THE NATIVE RAIL: the sender's signature, checked again against the keys the node holds at the pinned block
  if (native !== null) {
    const keysRead = body.nodeReads?.find((r) => r.id === 'accountKeys');
    const transaction = native.transaction;
    const refusedForSignature = body.verdict.reason === 'signature_mismatch';
    await attempt('payment.signature', async () => {
      if (keysRead === undefined) {
        // the receipt was refused before the signature was looked at, so it has no payer and is not a signature refusal
        const ok = body.payer === null && !refusedForSignature && body.verdict.decision === 'refuse';
        return {
          ok,
          detail: ok
            ? 'the receipt was refused before the sender signature was checked, and names no payer'
            : 'the receipt has no account keys read but its verdict or payer depends on the signature',
        };
      }
      if (transaction === null || reader.accountKeys === undefined || keysRead.account !== transaction.sender)
        return {
          ok: false,
          detail: 'the signature cannot be re-checked: no transaction or no key read for the sender',
        };
      const keys = await reader.accountKeys(transaction.sender, keysRead.blockHash);
      const verified = await verifyCcdSenderSignature(transaction, keys);
      const ok = verified === (body.payer !== null) && verified === !refusedForSignature;
      return {
        ok,
        detail: ok
          ? verified
            ? "the sender's signature verifies against the account's keys at the pinned block"
            : "the sender's signature does not verify against the account's keys at the pinned block, as the receipt says"
          : `the signature ${verified ? 'verifies' : 'does not verify'} but the receipt says otherwise`,
      };
    });
    if (refusedForSignature) {
      add('reads.coverage', 'skip', 'the signature was refused before any registry read');
      add('verdict.reevaluated', 'skip', 'the refusal is the signature check above');
      return;
    }
  }

  // every accepted namespace must have been read, both ways, or the verdict is not about the policy it names
  const find = (id: string, namespace: string): ReceiptReadV2 | undefined =>
    replayable.find((r) => r.id === id && r.namespace === namespace);
  const missing =
    native !== null
      ? find('agentOf', CCD_ACCOUNT_NAMESPACE) === undefined
        ? [CCD_ACCOUNT_NAMESPACE]
        : []
      : body.binding.accepted.filter(
          (ns) => find('ownerOfKey', ns) === undefined || find('agentByExternalReference', ns) === undefined,
        );
  add(
    'reads.coverage',
    missing.length === 0 ? 'pass' : 'fail',
    missing.length === 0
      ? native !== null
        ? `agentOf was read for the agent the payment names (${native.tokenClaim})`
        : `ownerOfKey and agentByExternalReference were read for every accepted namespace (${body.binding.accepted.join(', ')})`
      : `no recorded reads for ${missing.join(', ')}`,
  );
  if (missing.length > 0) return;

  // re-evaluate the verdict from the recorded return bytes
  await attempt('verdict.reevaluated', async () => {
    const decode = (read: ReceiptReadV2) =>
      reader.decodeReturn({
        moduleRef: read.moduleRef,
        contractName: read.contractName,
        entrypoint: read.entrypoint,
        blockHash: chain.block.hash,
        returnHex: read.returnHex,
      });
    const views: NamespaceView[] = [];
    let decision: DecisionV2;
    let walletNote = '';
    if (native !== null) {
      // the explicit native decision, over the recorded reads: the agent, and its wallet when the agent was Active
      const agent = parseAgentRecordExt(await decode(find('agentOf', CCD_ACCOUNT_NAMESPACE)!));
      const walletRead = replayable.find((r) => r.id === 'getAgentWallet');
      if (agent?.status === 'Active' && walletRead === undefined)
        return { ok: false, detail: 'the receipt names an Active agent but has no getAgentWallet read' };
      if (agent?.status !== 'Active' && walletRead !== undefined)
        return { ok: false, detail: 'the receipt has a getAgentWallet read for an agent that is not Active' };
      const wallet = walletRead === undefined ? undefined : parseAgentWallet(await decode(walletRead)).wallet;
      decision = decideNative({
        agent,
        wallet,
        sender: native.transaction!.sender,
        policy: body.policy,
      });
      if (wallet !== undefined) walletNote = `; the agent's registered wallet is ${wallet ?? 'none'}`;
    } else {
      for (const namespace of body.binding.accepted) {
        views.push({
          namespace,
          key: parseKeyRecord(await decode(find('ownerOfKey', namespace)!)),
          agent: parseAgentRecordExt(await decode(find('agentByExternalReference', namespace)!)),
        });
      }
      decision = decideV2({ views, policy: body.policy });
    }
    let verdict: VerdictV2 = decision.verdict;
    let decoded = decision.decoded;
    // a native payment of a token must be written in the decimals the token had at the pinned block
    if (native?.transaction?.kind === 'plt' && verdict.decision === 'accept') {
      const tokenRead = body.nodeReads?.find((r) => r.id === 'tokenInfo');
      if (tokenRead === undefined)
        return { ok: false, detail: 'an accepted native payment of a token has no tokenInfo node read' };
      if (reader.tokenInfo === undefined)
        return { ok: false, detail: 'this reader cannot read token information' };
      const info = await reader.tokenInfo(native.transaction.asset, tokenRead.blockHash);
      if (canonicalHash(info) !== tokenRead.responseSha256)
        return { ok: false, detail: 'the token information does not reproduce' };
      const invalid = tokenInvalidOf(native.transaction, info);
      if (invalid !== null) verdict = { decision: 'refuse', reason: 'token_invalid', detail: invalid };
      walletNote += `; the token has ${info?.decimals ?? 'no'} decimals at the pinned block`;
    }
    // the owner mandate, re-evaluated from the recorded read at the pinned block by the same function the gate used
    const mandatePolicy = body.policy.mandate;
    let mandateNote = '';
    if (
      verdict.decision === 'accept' &&
      decoded.selected !== null &&
      mandatePolicy !== undefined &&
      mandatePolicy !== 'off'
    ) {
      const metadataRead = replayable.find(
        (r) => r.id === 'getMetadata' && (r.key === undefined || r.key === MANDATE_KEY),
      );
      if (metadataRead === undefined)
        return {
          ok: false,
          detail: `policy.mandate is ${mandatePolicy} but the receipt has no getMetadata read`,
        };
      const record = parseMetadataRecord(await decode(metadataRead));
      const evmAuthorization = native === null ? (body.payment as ReceiptEvmPaymentV2).authorization : null;
      const terms =
        native !== null
          ? ccdMandateTerms(native)
          : evmAuthorization === null
            ? null
            : {
                network: body.payment.requirements.network,
                asset: body.payment.requirements.asset,
                payTo: evmAuthorization.to,
                value: evmAuthorization.value,
              };
      if (terms === null)
        return { ok: false, detail: 'an accepted receipt holds no payment to read the mandate against' };
      const applied = applyMandate({
        verdict,
        decoded,
        policy: mandatePolicy,
        valueHex: record.valueHex,
        slotUnix: Math.floor(Date.parse(chain.block.slotTime) / 1000),
        agentOwner: selectedOwner(decoded.selected),
        payment: terms,
      });
      verdict = applied.verdict;
      decoded = applied.decoded;
      mandateNote = `; the mandate is ${decoded.mandate?.status}`;
    }
    // the owner attestation, re-evaluated by the same function the gate used, at the pinned block
    let attestationNote = '';
    const attestationMode = body.policy.attestation;
    const wireRequirement = body.policy.attestationRequirement;
    const parsedRequirement =
      wireRequirement === undefined ? undefined : fromWireRequirement(wireRequirement);
    if (parsedRequirement !== undefined && !parsedRequirement.ok)
      return {
        ok: false,
        detail: `the recorded attestation requirement is not usable: ${parsedRequirement.why}`,
      };
    const attestationRequirement = parsedRequirement?.ok ? parsedRequirement.requirement : undefined;
    if (
      verdict.decision === 'accept' &&
      decoded.selected !== null &&
      attestationMode !== undefined &&
      attestationRequirement !== undefined
    ) {
      const anchorRead = replayable.find((r) => r.id === 'getMetadata' && r.key === ATTESTATION_KEY);
      if (anchorRead === undefined)
        return {
          ok: false,
          detail: `policy.attestation is ${attestationMode} but the receipt has no read of ${ATTESTATION_KEY}`,
        };
      const recorded = body.decoded?.attestation;
      if (recorded === undefined) return { ok: false, detail: 'the receipt records no attestation outcome' };
      const anchor = anchorText(parseMetadataRecord(await decode(anchorRead)).valueHex);
      const presentation = attachments?.attestationPresentation ?? null;
      let attestation = recorded;
      if (recorded.presentationSha256 !== null && presentation === null) {
        // shared without its presentation: the outcome cannot be re-proved, but the verdict must still follow from it
        attestationNote =
          '; the presentation is not attached, so the attestation outcome is taken as recorded and its proof was not re-checked';
      } else {
        const registry: RegistryAddresses = {
          keyRegistry: chain.keyRegistry,
          agentRegistry: chain.agentRegistry,
        };
        const genesis = networkByGenesis(chain.genesisHash);
        if (genesis === undefined) return { ok: false, detail: 'the network is not one this software knows' };
        const again = await checkAttestation({
          reader,
          presentation,
          anchor,
          requirement: attestationRequirement,
          tokenAddress: badgeShort(registry, decoded.selected.tokenId),
          owner: selectedOwner(decoded.selected),
          block: {
            hash: chain.block.hash,
            height: chain.block.height,
            slotTime: chain.block.slotTime,
            finalized: true,
          },
          network: genesis === NETWORK_CONFIGS.mainnet ? 'Mainnet' : 'Testnet',
        });
        if (!same(again.decoded, recorded))
          return {
            ok: false,
            detail: 'the attestation outcome does not reproduce from the presentation and the chain',
          };
        // (a native payment's receipt also holds the read of the sender's keys, which is not part of the attestation check)
        if (
          !same(
            again.nodeReads,
            (body.nodeReads ?? []).filter((r) => r.id !== 'accountKeys'),
          )
        )
          return { ok: false, detail: 'the attestation reads do not reproduce' };
        attestation = again.decoded;
        attestationNote = `; the attestation is ${attestation.status} and reproduces from the presentation and the chain`;
      }
      const applied = applyAttestation({ verdict, decoded, mode: attestationMode, attestation });
      verdict = applied.verdict;
      decoded = applied.decoded;
    }
    const ok =
      same(verdict, body.verdict) &&
      same(decision.pin, body.pin) &&
      same(decoded, body.decoded) &&
      same(decoded.selected?.namespace ?? null, body.binding.matched);
    let detail = ok
      ? `the verdict, pin result, decoded fields and matched namespace reproduce from the recorded bytes${walletNote}${mandateNote}${attestationNote}`
      : 'the recorded verdict does not follow from the recorded bytes';
    // (a native receipt's agentOf read is its primary read, not a context read)
    const prior = native !== null ? undefined : replayable.find((r) => r.id === 'agentOf');
    if (ok && prior !== undefined) {
      const classification = classifyContext({
        record: parseAgentRecord(await decode(prior)),
        referenceOwner: referenceOwnerV2(views, body.policy),
      });
      const contextOk = body.context?.classification === classification;
      detail += contextOk ? `; context is ${classification}` : `; context should be ${classification}`;
      return { ok: contextOk, detail };
    }
    return { ok, detail };
  });
}
