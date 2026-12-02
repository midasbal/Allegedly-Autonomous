import { canonicalJson } from './canonical-json.js';
import { ChainReadError } from './chain/pacer.js';
import type { ChainReader } from './chain/reader.js';
import { evaluatePayment } from './payment.js';
import { DEFAULT_POLICY, policyHash } from './policy.js';
import { receiptId, recoverRecorderPublicKey, verifyRecorderSignature } from './receipt.js';
import type { TrustedModules } from './networks.js';
import { validateReceipt } from './receipt-validate.js';
import { replayValidatedV2 } from './replay-v2.js';
import { classifyContext, decide } from './resolver.js';
import {
  READ_TARGETS,
  expectedParameterJson,
  parseAgentRecord,
  parseKeyRecord,
  TESTNET_REGISTRY,
  readAgentByExternalReference,
  readOwnerOfKey,
  type ReadId,
} from './registry.js';
import type { SettlementChecker } from './settlement.js';
import type { ReceiptV2 } from './types-v2.js';
import type {
  Receipt,
  ReceiptBody,
  ReceiptPayment,
  ReceiptRead,
  RegistryAddresses,
  X402Requirements,
} from './types.js';

/**
 * pass: checked and it holds. fail: checked and it does not hold, or could not be checked. skip: not
 * applicable or not requested. warn: checked, nothing was tampered with, but the finding is one a reader
 * should see (for example that the recorder is not a registered agent). A warn never fails a replay.
 */
export interface ReplayCheck {
  name: string;
  result: 'pass' | 'fail' | 'skip' | 'warn';
  detail: string;
}

export interface ReplayReport {
  receiptId: string;
  /** True when no check failed. Skipped and warned checks do not fail a replay, but they are listed. */
  ok: boolean;
  checks: ReplayCheck[];
}

export interface ReplayOptions {
  reader: ChainReader;
  /** Confirms the optional settlement addendum on the payment network. Without one, that check is skipped. */
  settlementChecker?: SettlementChecker;
  /**
   * Whether to resolve the recorder's own key at the receipt's pinned block (recorder.accountable). It costs
   * two more contract reads and is on by default. It only runs for a signed receipt that pins a block.
   */
  recorderAccountability?: boolean;
  /**
   * The registry contracts this verifier trusts. A receipt names its own registries, and a forged one could name
   * contracts its author deployed. Replay checks the receipt against what it names, but only reports a recorder as
   * accountable, and reports chain.registry as a pass, when they are these. Default: the testnet deployment.
   */
  trustedRegistry?: RegistryAddresses;
  /**
   * Receipt v2 only: the modules this verifier trusts to run the registries. A module outside it is reported as a
   * warning, not a failure, because replay still checks every read byte for byte. Default: the set configured for the
   * network the receipt names.
   */
  trustedModules?: TrustedModules;
}

const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);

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
      : {
          accepted: Object.fromEntries(Object.entries(p.accepted).filter(([, value]) => value !== null)),
        };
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

const PAYMENT_LEVEL_REASONS = new Set(['precheck_failed', 'unsupported_signature', 'signature_mismatch']);

/**
 * Replays a receipt: recomputes everything that can be recomputed and re-reads every chain read at the
 * pinned block. Each check reports pass, fail or skip. A receipt proves what was resolved at that block,
 * not that a payment settled.
 */
export async function replay(receipt: unknown, options: ReplayOptions): Promise<ReplayReport> {
  const problems = validateReceipt(receipt);
  const rawId =
    typeof receipt === 'object' && receipt !== null ? (receipt as { id?: unknown }).id : undefined;
  const receiptIdText = typeof rawId === 'string' && /^[0-9a-f]{64}$/.test(rawId) ? rawId : '';
  if (problems.length > 0) {
    const shown = problems.slice(0, 5).join('; ');
    const more = problems.length > 5 ? ` (and ${problems.length - 5} more)` : '';
    return {
      receiptId: receiptIdText,
      ok: false,
      checks: [{ name: 'receipt.structure', result: 'fail', detail: `${shown}${more}` }],
    };
  }
  try {
    // Dispatch on the receipt version: each version has its own schema, recorder prefix and decision rules.
    if ((receipt as { v?: unknown }).v === '2') return await replayValidatedV2(receipt as ReceiptV2, options);
    return await replayValidated(receipt as Receipt, options);
  } catch (error) {
    // Fail closed: an unexpected error never turns into a pass.
    const why = error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
    return {
      receiptId: receiptIdText,
      ok: false,
      checks: [{ name: 'replay.error', result: 'fail', detail: `the replay stopped: ${why}` }],
    };
  }
}

async function replayValidated(receipt: Receipt, options: ReplayOptions): Promise<ReplayReport> {
  const checks: ReplayCheck[] = [];
  const add = (name: string, result: ReplayCheck['result'], detail: string): void => {
    checks.push({ name, result, detail });
  };
  const body: ReceiptBody = receipt.body;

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

  // 2. the payment: prechecks, signature rule, digest, key recovery
  const evaluation = await evaluatePayment(
    reconstructPayload(body.payment),
    reconstructRequirements(body.payment),
    {
      policy: body.policy,
      nowUnix: Number(body.observedAtUnix),
    },
  );
  add(
    'payment.snapshot',
    same(evaluation.payment, body.payment) ? 'pass' : 'fail',
    same(evaluation.payment, body.payment)
      ? 'the recorded payment reproduces, including the EIP-712 digest'
      : 'the recorded payment does not reproduce',
  );
  add(
    'payment.signer',
    same(evaluation.recovered, body.recovered) ? 'pass' : 'fail',
    same(evaluation.recovered, body.recovered)
      ? 'the recovered key and address match'
      : 'the recovered key differs from the receipt',
  );
  const paymentLevel = PAYMENT_LEVEL_REASONS.has(body.verdict.reason);
  const paymentVerdictOk = paymentLevel
    ? same(evaluation.verdict, body.verdict)
    : evaluation.verdict === null;
  add(
    'payment.verdict',
    paymentVerdictOk ? 'pass' : 'fail',
    paymentVerdictOk
      ? 'the payment-level outcome reproduces'
      : `re-evaluation gave ${JSON.stringify(evaluation.verdict)}`,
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
    await replayChain(body, evaluation.recovered?.publicKey, options.reader, add);
  }

  // 4. the recorder
  const signature = await verifyRecorderSignature(receipt);
  add('recorder.signature', signature.present ? (signature.ok ? 'pass' : 'fail') : 'skip', signature.detail);
  if (options.recorderAccountability !== false) {
    await replayRecorderAccountability(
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
  } else if (options.settlementChecker === undefined) {
    add('settlement', 'skip', 'no EVM endpoint was supplied to confirm the settlement transaction');
  } else if (body.payment.authorization === null) {
    add('settlement', 'fail', 'the receipt holds no authorization to match against the settlement');
  } else {
    const result = await options.settlementChecker(receipt.settlement, {
      asset: body.payment.requirements.asset,
      from: body.payment.authorization.from,
      nonce: body.payment.authorization.nonce,
    });
    add('settlement', result.ok ? 'pass' : 'fail', result.detail);
  }

  return { receiptId: receipt.id, ok: checks.every((c) => c.result !== 'fail'), checks };
}

/**
 * Resolves the recorder's own key in the registries at the receipt's pinned block, so a reader can see
 * whether the party that signed the receipt was itself an accountable agent at that block. A recorder that
 * was not registered then is a finding (warn), not a tampered receipt (fail).
 */
async function replayRecorderAccountability(
  receipt: Receipt,
  signatureOk: boolean,
  reader: ChainReader,
  add: (name: string, result: ReplayCheck['result'], detail: string) => void,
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
  try {
    const [owner, agent] = await Promise.all([
      readOwnerOfKey(reader, registry, publicKey, chain.block.hash),
      readAgentByExternalReference(reader, registry, publicKey, chain.block.hash),
    ]);
    const decision = decide({ key: owner.record, agent: agent.record, policy: DEFAULT_POLICY });
    if (decision.verdict.decision === 'accept') {
      add(
        name,
        'pass',
        `the recorder key is bound to an active agent (token ${decision.decoded.tokenId}) owned by ${decision.decoded.keyOwner} at block height ${chain.block.height}`,
      );
    } else {
      add(
        name,
        'warn',
        `the recorder key was not an accountable agent at block height ${chain.block.height}: ${decision.verdict.reason}`,
      );
    }
  } catch (error) {
    const text = error instanceof ChainReadError ? `${error.kind}: ${error.message}` : 'read failed';
    add(name, 'fail', `could not resolve the recorder key: ${text}`);
  }
}

async function replayChain(
  body: ReceiptBody,
  publicKey: string | undefined,
  reader: ChainReader,
  add: (name: string, result: ReplayCheck['result'], detail: string) => void,
): Promise<void> {
  const chain = body.chain!;
  const registry: RegistryAddresses = { keyRegistry: chain.keyRegistry, agentRegistry: chain.agentRegistry };
  const attempt = async (name: string, fn: () => Promise<{ ok: boolean; detail: string }>): Promise<void> => {
    try {
      const { ok, detail } = await fn();
      add(name, ok ? 'pass' : 'fail', detail);
    } catch (error) {
      const text =
        error instanceof ChainReadError
          ? `${error.kind}: ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error);
      add(name, 'fail', `could not read the node: ${text}`);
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

  const byId = new Map<ReadId, ReceiptRead>(body.reads.map((r) => [r.id, r]));
  for (const read of body.reads) {
    const target = READ_TARGETS[read.id];
    const token = read.id === 'agentOf' ? body.context?.token : undefined;
    await attempt(`read.${read.id}.module`, async () => {
      const moduleRef = await reader.moduleRefAt(read.contract, chain.block.hash);
      return {
        ok: moduleRef === read.moduleRef,
        detail:
          moduleRef === read.moduleRef ? 'module reference matches' : `the instance ran module ${moduleRef}`,
      };
    });
    await attempt(`read.${read.id}.parameter`, async () => {
      if (read.id !== 'agentOf' && publicKey === undefined)
        return { ok: false, detail: 'no recovered key to rebuild the parameter from' };
      if (read.id === 'agentOf' && token === undefined)
        return { ok: false, detail: 'the receipt has no context token for this read' };
      const json = expectedParameterJson(read.id, {
        registry,
        ...(publicKey !== undefined ? { publicKey } : {}),
        ...(token !== undefined ? { token } : {}),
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
            ? 'the read was about the recovered key (or the context token)'
            : `rebuilt parameter is ${hex}`,
      };
    });
    await attempt(`read.${read.id}.return`, async () => {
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

  // re-evaluate the verdict from the recorded return bytes
  const owner = byId.get('ownerOfKey');
  const agent = byId.get('agentByExternalReference');
  if (owner === undefined || agent === undefined) {
    add('verdict.reevaluated', 'fail', 'the receipt does not record both registry reads');
    return;
  }
  await attempt('verdict.reevaluated', async () => {
    const decode = (read: ReceiptRead) =>
      reader.decodeReturn({
        moduleRef: read.moduleRef,
        contractName: read.contractName,
        entrypoint: read.entrypoint,
        blockHash: chain.block.hash,
        returnHex: read.returnHex,
      });
    const key = parseKeyRecord(await decode(owner));
    const agentRecord = parseAgentRecord(await decode(agent));
    const decision = decide({ key, agent: agentRecord, policy: body.policy });
    const ok =
      same(decision.verdict, body.verdict) &&
      same(decision.pin, body.pin) &&
      same(decision.decoded, body.decoded);
    let detail = ok
      ? 'the verdict, pin result and decoded fields reproduce from the recorded bytes'
      : 'the recorded verdict does not follow from the recorded bytes';
    const prior = byId.get('agentOf');
    if (ok && prior !== undefined) {
      const classification = classifyContext({
        record: parseAgentRecord(await decode(prior)),
        referenceOwner: body.policy.pin?.expectedOwner ?? key?.owner ?? null,
      });
      const contextOk = body.context?.classification === classification;
      detail += contextOk ? `; context is ${classification}` : `; context should be ${classification}`;
      return { ok: contextOk, detail };
    }
    return { ok, detail };
  });
}
