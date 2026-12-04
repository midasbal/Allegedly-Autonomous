// The six tools. Each is a thin wrapper over a function that already exists in @allegedly-autonomous/core, takes its input already
// size-checked (see schemas.ts), and returns { result, summary }. Nothing here signs, sends a transaction or writes a file.
import { parseBindingProofFile } from '@allegedly-autonomous/binding';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  CARD_NOTICE,
  DEFAULT_POLICY,
  NETWORK_CONFIGS,
  assertAnyReceiptShape,
  bytesToHex,
  checkAgentCard,
  compressPublicKey,
  createSettlementChecker,
  defaultAcceptNamespaces,
  finalizeReceiptV2,
  hexToBytes,
  namespaceForChain,
  networkByGenesis,
  parseAdvert,
  parseAcceptNamespaces,
  parsePolicyV2,
  parseRequirements,
  readKeyStatus,
  replay,
  resolvePayee,
  resolveV2,
  tokenFromText,
  verifyBundleOffline,
  verifyBundleOnline,
  type CardFetcher,
  type ChainReader,
  type ConfiguredNetworkName,
  type Hex,
} from '@allegedly-autonomous/core';
import { publicKeyToAddress } from 'viem/accounts';
import {
  inSummary,
  newBudget,
  shortHex,
  untrusted,
  wrapOutside,
  type Budget,
  type Untrusted,
} from './untrusted.js';

/** What the server needs from the outside world. Tests replace it; the real one is in bin.ts. */
export interface ToolDeps {
  /** The chain reader of one network. It is asked for once per call and may be shared between calls. */
  reader(network: ConfiguredNetworkName): ChainReader;
  /** How a card is fetched. */
  fetchCard: CardFetcher;
  /** The current time in unix seconds. */
  nowUnix(): number;
  /**
   * The EVM RPC url a settlement addendum is confirmed with, from the operator's configuration. Never from a tool input: a
   * model cannot point the server at an address of its choosing.
   */
  settlementRpcUrl?: string;
}

/** A refusal of the input, not a failure of the server. The message is ours but may quote the input, so it is returned untrusted. */
export class InputError extends Error {}

/** Runs the parsing step of a tool: anything it throws is a refusal of the input. */
function parsing<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new InputError(error instanceof Error ? error.message : 'invalid input');
  }
}

export interface ToolOutput {
  /** The structured result. Every string in it that came from the outside is inside an untrusted field. */
  result: Record<string, unknown>;
  /** One line, built only from fixed words, counts, closed-set values and identifiers. */
  summary: string;
}

/** The fixed sentences of this software that appear in what the tools wrap, so they are not mistaken for outside text. */
const CONSTANTS: ReadonlySet<string> = new Set(['Resolution receipt. Not proof of payment.', CARD_NOTICE]);

const wrap = (value: unknown, source: string, budget: Budget): unknown =>
  wrapOutside(value, source, budget, CONSTANTS);

const namesNetwork = (network: ConfiguredNetworkName) => NETWORK_CONFIGS[network];

/** The default namespaces of a network: the chain a key is most likely bound under, then the legacy bare namespace. */
export const DEFAULT_CHAIN: Record<ConfiguredNetworkName, string> = { testnet: '84532', mainnet: '1' };

// ---------------------------------------------------------------------------------------------------------------------

export interface ResolvePaymentInput {
  payment: unknown;
  requirements: unknown;
  policy?: unknown;
  network: ConfiguredNetworkName;
  nowUnix?: number | undefined;
}

/** A payment as JSON, or the base64 text of the PAYMENT-SIGNATURE header. */
function decodePayment(payment: unknown): unknown {
  if (typeof payment !== 'string') return payment;
  const text = payment.trim();
  try {
    return JSON.parse(text);
  } catch {
    // fall through to base64
  }
  try {
    return JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
  } catch {
    throw new InputError('the payment is neither JSON nor a base64 encoded JSON payload');
  }
}

export async function resolvePayment(input: ResolvePaymentInput, deps: ToolDeps): Promise<ToolOutput> {
  const config = namesNetwork(input.network);
  const paymentPayload = decodePayment(input.payment);
  const requirements = parsing(() => parseRequirements(input.requirements));
  const policy = parsing(() => (input.policy === undefined ? DEFAULT_POLICY : parsePolicyV2(input.policy)));
  const resolution = await resolveV2({
    paymentPayload,
    requirements,
    policy,
    reader: deps.reader(input.network),
    registry: config.registry,
    nowUnix: input.nowUnix ?? deps.nowUnix(),
  });
  // unsigned: no recorder key is ever loaded into this server
  const receipt = await finalizeReceiptV2(resolution.body, {});
  const budget = newBudget();
  const { verdict } = resolution;
  return {
    result: {
      network: input.network,
      verdict: wrap(verdict, 'verdict', budget),
      // for reading: every string from the outside is inside an untrusted field, so this copy is not byte-exact and cannot be replayed
      receipt: wrap(receipt, 'receipt', budget),
      // for passing on: the exact receipt, as base64 of its JSON. It is not for reading (it holds seller text unwrapped), and it is
      // what replay_receipt takes as receiptBase64
      receiptBase64: Buffer.from(JSON.stringify(receipt)).toString('base64'),
      signed: false,
    },
    summary: `${inSummary(verdict.decision)}: ${inSummary(verdict.reason)} on ${input.network}; unsigned receipt ${shortHex(receipt.id)}`,
  };
}

// ---------------------------------------------------------------------------------------------------------------------

export interface ReplayReceiptInput {
  receipt?: unknown;
  /** The exact receipt as base64 of its JSON, the form resolve_payment returns for passing on. */
  receiptBase64?: string | undefined;
  recorderCheck?: boolean | undefined;
}

export async function replayReceipt(input: ReplayReceiptInput, deps: ToolDeps): Promise<ToolOutput> {
  if ((input.receipt === undefined) === (input.receiptBase64 === undefined))
    throw new InputError('give exactly one of receipt and receiptBase64');
  const receipt: unknown = parsing(() =>
    input.receiptBase64 === undefined
      ? input.receipt
      : (JSON.parse(Buffer.from(input.receiptBase64, 'base64').toString('utf8')) as unknown),
  );
  parsing(() => assertAnyReceiptShape(receipt));
  // the node of the network the receipt names, so a mainnet receipt is replayed against mainnet
  const genesis = (receipt as { body?: { chain?: { genesisHash?: unknown } | null } }).body?.chain
    ?.genesisHash;
  const config = typeof genesis === 'string' ? networkByGenesis(genesis) : undefined;
  const network: ConfiguredNetworkName = config?.name ?? 'testnet';
  const report = await replay(receipt, {
    reader: deps.reader(network),
    recorderAccountability: input.recorderCheck !== false,
    trustedRegistry: NETWORK_CONFIGS[network].registry,
    ...(deps.settlementRpcUrl !== undefined
      ? { settlementChecker: createSettlementChecker(deps.settlementRpcUrl) }
      : {}),
  });
  const budget = newBudget();
  const count = (result: string): number => report.checks.filter((c) => c.result === result).length;
  return {
    result: {
      network,
      ok: report.ok,
      receiptId: wrap(report.receiptId, 'receiptId', budget),
      checks: report.checks.map((c) => ({
        name: wrap(c.name, 'check.name', budget),
        result: c.result,
        detail: untrusted('check.detail', String(c.detail), budget),
      })),
    },
    summary: `${report.ok ? 'PASS' : 'FAIL'}: ${report.checks.length} checks, ${count('fail')} failed, ${count('warn')} warned, ${count('skip')} skipped, on ${network}`,
  };
}

// ---------------------------------------------------------------------------------------------------------------------

export interface KeyStatusToolInput {
  publicKey?: string | undefined;
  proof?: unknown;
  network: ConfiguredNetworkName;
  namespaces?: string[] | undefined;
  priorToken?: string | undefined;
}

/** A public key as 130 hex characters (uncompressed) or 66 (compressed), with the EVM address when the full key is known. */
function publicKeyOf(text: string): { compressed: string; address: string | null } {
  const hex = text.replace(/^0x/i, '').toLowerCase();
  if (/^04[0-9a-f]{128}$/.test(hex))
    return {
      compressed: bytesToHex(compressPublicKey(hexToBytes(`0x${hex}`))),
      address: publicKeyToAddress(`0x${hex}` as Hex),
    };
  if (/^0[23][0-9a-f]{64}$/.test(hex)) return { compressed: hex, address: null };
  throw new InputError('the public key must be 66 hex characters (compressed) or 130 (uncompressed)');
}

export async function keyStatus(input: KeyStatusToolInput, deps: ToolDeps): Promise<ToolOutput> {
  const given = [input.publicKey, input.proof].filter((v) => v !== undefined);
  if (given.length !== 1) throw new InputError('give exactly one of publicKey and proof');
  let proofNamespace: string | undefined;
  let rawKey: string;
  if (input.publicKey !== undefined) rawKey = input.publicKey;
  else {
    const proof = parsing(() => parseBindingProofFile(input.proof));
    rawKey = proof.publicKey;
    proofNamespace = proof.request.namespace;
  }
  const key = parsing(() => publicKeyOf(rawKey));
  const config = namesNetwork(input.network);
  let namespaces = parsing(() =>
    input.namespaces === undefined
      ? defaultAcceptNamespaces(namespaceForChain(DEFAULT_CHAIN[input.network]))
      : parseAcceptNamespaces(input.namespaces),
  );
  // the namespace a proof was signed for is read first, so a proof of a binding is looked up where it was made
  if (proofNamespace !== undefined && !namespaces.includes(proofNamespace))
    namespaces = [proofNamespace, ...namespaces];
  const status = await readKeyStatus({
    reader: deps.reader(input.network),
    registry: config.registry,
    publicKey: key.compressed,
    namespaces,
    trustedModules: config.trustedModules,
    ...(input.priorToken !== undefined ? { priorToken: input.priorToken } : {}),
  });
  const budget = newBudget();
  const bound = status.views.filter((v) => v.key !== null);
  return {
    result: {
      network: input.network,
      evmAddress: key.address,
      publicKey: key.compressed,
      block: { height: status.block.height, hash: status.block.hash },
      modules: status.modules,
      namespaces,
      views: wrap(status.views, 'views', budget),
      selected: status.decoded === null ? null : wrap(status.decoded.selected, 'selected', budget),
      verdict: wrap(status.verdict, 'verdict', budget),
      context: wrap(status.context, 'context', budget),
    },
    summary: `${inSummary(status.verdict.decision)}: ${inSummary(status.verdict.reason)}; the key is bound under ${bound.length} of ${namespaces.length} namespaces on ${input.network}`,
  };
}

// ---------------------------------------------------------------------------------------------------------------------

export interface CheckPayeeInput {
  paymentRequired: unknown;
  index?: number | undefined;
  network: ConfiguredNetworkName;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export async function checkPayee(input: CheckPayeeInput, deps: ToolDeps): Promise<ToolOutput> {
  const required = parsing(() => {
    if (!isRecord(input.paymentRequired)) throw new Error('the PaymentRequired answer must be an object');
    return input.paymentRequired;
  });
  const accepts = required['accepts'];
  if (!Array.isArray(accepts) || accepts.length === 0)
    throw new InputError('the PaymentRequired answer lists no accepted requirement');
  const index = input.index ?? 0;
  const chosen = accepts[index];
  if (!isRecord(chosen)) throw new InputError('there is no requirement at that index');
  const payNetwork = chosen['network'];
  const payTo = chosen['payTo'];
  if (typeof payNetwork !== 'string' || typeof payTo !== 'string')
    throw new InputError('the chosen requirement has no network or payTo');
  const config = namesNetwork(input.network);
  const budget = newBudget();
  const extensions = isRecord(required['extensions']) ? required['extensions'] : undefined;
  const chosenView = wrap(
    { network: payNetwork, asset: chosen['asset'] ?? null, amount: chosen['amount'] ?? null, payTo },
    'chosen',
    budget,
  );
  const parsed = parseAdvert(extensions?.[ACCOUNTABILITY_EXTENSION_KEY]);
  if (!parsed.ok) {
    // no advertisement, or one this software cannot read: there is no claim about who is paid (the agent treats it the same way)
    return {
      result: {
        network: input.network,
        chosen: chosenView,
        advertisement: { readable: false, why: untrusted('advertisement.why', parsed.why, budget) },
        payee: { accountable: false, reason: 'payee_not_advertised' },
      },
      summary: 'not accountable: payee_not_advertised (the seller advertised nothing this software can read)',
    };
  }
  const resolution = await resolvePayee({
    reader: deps.reader(input.network),
    advert: parsed.advert,
    network: payNetwork,
    payTo,
    registry: config.registry,
    trustedModules: config.trustedModules,
  });
  return {
    result: {
      network: input.network,
      chosen: chosenView,
      advertisement: { readable: true },
      payee: {
        accountable: resolution.accountable,
        reason: wrap(resolution.reason, 'payee.reason', budget),
        rail: resolution.rail,
        owner: wrap(resolution.owner, 'payee.owner', budget),
        token: wrap(resolution.token, 'payee.token', budget),
        namespace: wrap(resolution.namespace, 'payee.namespace', budget),
        block: resolution.block,
        readCount: resolution.reads.length,
      },
    },
    summary: `${resolution.accountable ? 'accountable' : 'not accountable'}: ${inSummary(resolution.reason)} (${resolution.rail} rail, ${resolution.reads.length} reads on ${input.network})`,
  };
}

// ---------------------------------------------------------------------------------------------------------------------

export interface CheckCardInput {
  token: string;
  network: ConfiguredNetworkName;
  block?: string | undefined;
}

export async function checkCard(input: CheckCardInput, deps: ToolDeps): Promise<ToolOutput> {
  const config = namesNetwork(input.network);
  const named = tokenFromText(input.token, config);
  if (!named.ok) throw new InputError(named.why);
  const reader = deps.reader(input.network);
  const evidence = await checkAgentCard({
    reader: reader.session?.() ?? reader,
    registry: config.registry,
    genesisHash: config.genesisHash,
    token: named.token,
    ...(input.block !== undefined ? { blockHash: input.block } : {}),
    fetchCard: deps.fetchCard,
    nowUnix: deps.nowUnix(),
  });
  const budget = newBudget();
  // the fixed notice is ours; everything else in the evidence came from the card, the registry or the host that served it
  const { notice, ...rest } = evidence;
  return {
    result: {
      network: input.network,
      evidence: wrap(rest, 'card', budget),
      notice,
    },
    summary: `badge ${evidence.badge.valid ? 'VALID' : 'NOT VALID'}: agent ${inSummary(evidence.agentStatus ?? 'not found')}, hashes ${evidence.match === null ? 'not compared' : evidence.match ? 'match' : 'differ'}, ${evidence.cardIssues.length} card issues, on ${input.network}`,
  };
}

// ---------------------------------------------------------------------------------------------------------------------

export interface VerifyBundleInput {
  bundle: unknown;
  online?: boolean | undefined;
  network: ConfiguredNetworkName;
}

export async function verifyBundle(input: VerifyBundleInput, deps: ToolDeps): Promise<ToolOutput> {
  const online = input.online === true;
  const report = online
    ? await verifyBundleOnline(input.bundle, {
        reader: deps.reader(input.network),
        replayOptions: { trustedRegistry: NETWORK_CONFIGS[input.network].registry },
      })
    : await verifyBundleOffline(input.bundle);
  const budget = newBudget();
  const count = (result: string): number => report.checks.filter((c) => c.result === result).length;
  return {
    result: {
      mode: online ? 'online' : 'offline',
      network: online ? input.network : null,
      ok: report.ok,
      checks: report.checks.map((c) => ({
        name: wrap(c.name, 'check.name', budget),
        result: c.result,
        detail: untrusted('check.detail', String(c.detail), budget),
      })),
    },
    summary: `${report.ok ? 'PASS' : 'FAIL'}: ${online ? 'online' : 'offline'}, ${report.checks.length} checks, ${count('fail')} failed, ${count('warn')} warned${online ? '' : ' (offline means self-consistent, not true)'}`,
  };
}

export type { Untrusted };
