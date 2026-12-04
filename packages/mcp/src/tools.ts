// The six tools. Each is a thin wrapper over a function that already exists in @allegedly-autonomous/core. Their inputs are checked
// against the strict, size-limited SHAPES in server.ts before they get here, and each returns { result, summary }. `result` is RAW:
// the server wraps it by position (provenance.ts, untrusted.ts) before it leaves, so a tool never decides what is outside text.
// Nothing here signs, sends a transaction or writes a file.
import { parseBindingProofFile } from '@allegedly-autonomous/binding';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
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
import { AGENT_STATUSES, DECISIONS, PAYEE_REASONS, RAILS, VERDICT_REASONS } from './provenance.js';
import { inSet, shortHex } from './untrusted.js';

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

/** The reasons a refusal of an input can carry besides its text. */
export type InputReason = 'unknown_network';

/** A refusal of the input, not a failure of the server. The message is ours but may quote the input, so it is returned untrusted. */
export class InputError extends Error {
  constructor(
    message: string,
    readonly reason?: InputReason,
  ) {
    super(message);
  }
}

/** Runs the parsing step of a tool: anything it throws is a refusal of the input. */
function parsing<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new InputError(error instanceof Error ? error.message : 'invalid input');
  }
}

export interface ToolOutput {
  /** The RAW structured result. The server wraps it by position before it is returned. */
  result: Record<string, unknown>;
  /** One line, built only from fixed words, counts and members of closed sets. */
  summary: string;
}

const namesNetwork = (network: ConfiguredNetworkName) => NETWORK_CONFIGS[network];

/** The default chain of a network: the one a key is most likely bound under (Base Sepolia, Ethereum). */
export const DEFAULT_CHAIN: Record<ConfiguredNetworkName, string> = { testnet: '84532', mainnet: '1' };

const verdictWords = (verdict: { decision: unknown; reason: unknown }): string =>
  `${inSet(DECISIONS, verdict.decision)}: ${inSet(VERDICT_REASONS, verdict.reason)}`;

// ---------------------------------------------------------------------------------------------------------------------

export interface ResolvePaymentInput {
  payment: unknown;
  requirements: unknown;
  policy?: unknown;
  network: ConfiguredNetworkName;
  /** The caller's clock for the validity window. Absent: the server's. The result says which was used. */
  nowUnix?: number | undefined;
  /** Also return the exact receipt as base64, for replay_receipt. Never to be decoded and read. */
  includeExact?: boolean | undefined;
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
  const { verdict } = resolution;
  return {
    result: {
      network: input.network,
      verdict,
      // for reading: every string from the outside is inside an untrusted field, so this copy is not byte-exact and cannot be replayed
      receipt,
      // for passing on, and only when asked: the exact receipt as base64 of its JSON, what replay_receipt takes as receiptBase64.
      // It holds seller text unwrapped, so it is never to be decoded and read
      ...(input.includeExact === true
        ? { receiptBase64: Buffer.from(JSON.stringify(receipt)).toString('base64') }
        : {}),
      signed: false,
      // where the clock of the validity window came from: the caller's, or this server's
      timeSource: input.nowUnix !== undefined ? 'input' : 'server',
    },
    summary: `${verdictWords(verdict)} on ${input.network}; unsigned receipt ${shortHex(receipt.id)}; time from the ${input.nowUnix !== undefined ? 'input' : 'server'}`,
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
  // The node of the network the receipt names. A receipt that names a chain this server has no configuration for is refused: it is
  // not replayed against a default network. A receipt that read no chain (a refusal before any read) names none, and needs none.
  const chain = (receipt as { body?: { chain?: { genesisHash?: unknown } | null } }).body?.chain;
  let network: ConfiguredNetworkName | null = null;
  if (chain !== null && chain !== undefined) {
    const known = typeof chain.genesisHash === 'string' ? networkByGenesis(chain.genesisHash) : undefined;
    if (known === undefined)
      throw new InputError(
        'the receipt names a chain (its genesis hash) that is not testnet or mainnet, so it cannot be replayed here',
        'unknown_network',
      );
    network = known.name;
  }
  const readOn: ConfiguredNetworkName = network ?? 'testnet';
  const report = await replay(receipt, {
    reader: deps.reader(readOn),
    recorderAccountability: input.recorderCheck !== false,
    trustedRegistry: NETWORK_CONFIGS[readOn].registry,
    ...(deps.settlementRpcUrl !== undefined
      ? { settlementChecker: createSettlementChecker(deps.settlementRpcUrl) }
      : {}),
  });
  const count = (result: string): number => report.checks.filter((c) => c.result === result).length;
  return {
    result: {
      network,
      ok: report.ok,
      receiptId: report.receiptId,
      checks: report.checks.map((c) => ({ name: c.name, result: c.result, detail: String(c.detail) })),
    },
    summary: `${report.ok ? 'PASS' : 'FAIL'}: ${report.checks.length} checks, ${count('fail')} failed, ${count('warn')} warned, ${count('skip')} skipped, on ${network ?? 'no chain'}`,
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
  const bound = status.views.filter((v) => v.key !== null);
  return {
    result: {
      network: input.network,
      evmAddress: key.address,
      publicKey: key.compressed,
      block: { height: status.block.height, hash: status.block.hash },
      modules: status.modules,
      namespaces,
      views: status.views,
      selected: status.decoded === null ? null : status.decoded.selected,
      verdict: status.verdict,
      context: status.context,
    },
    summary: `${verdictWords(status.verdict)}; the key is bound under ${bound.length} of ${namespaces.length} namespaces on ${input.network}`,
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
  const extensions = isRecord(required['extensions']) ? required['extensions'] : undefined;
  const chosenView = {
    network: payNetwork,
    asset: chosen['asset'] ?? null,
    amount: chosen['amount'] ?? null,
    payTo,
  };
  const parsed = parseAdvert(extensions?.[ACCOUNTABILITY_EXTENSION_KEY]);
  if (!parsed.ok) {
    // no advertisement, or one this software cannot read: there is no claim about who is paid (the agent treats it the same way)
    return {
      result: {
        network: input.network,
        chosen: chosenView,
        advertisement: { readable: false, why: parsed.why },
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
        reason: resolution.reason,
        rail: resolution.rail,
        owner: resolution.owner,
        token: resolution.token,
        namespace: resolution.namespace,
        block: resolution.block,
        readCount: resolution.reads.length,
      },
    },
    summary: `${resolution.accountable ? 'accountable' : 'not accountable'}: ${inSet(PAYEE_REASONS, resolution.reason)} (${inSet(RAILS, resolution.rail)} rail, ${resolution.reads.length} reads on ${input.network})`,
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
  return {
    result: { network: input.network, evidence },
    summary: `badge ${evidence.badge.valid ? 'VALID' : 'NOT VALID'}: agent ${inSet(AGENT_STATUSES, evidence.agentStatus ?? 'not found')}, hashes ${evidence.match === null ? 'not compared' : evidence.match ? 'match' : 'differ'}, ${evidence.cardIssues.length} card issues, on ${input.network}`,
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
  const count = (result: string): number => report.checks.filter((c) => c.result === result).length;
  return {
    result: {
      mode: online ? 'online' : 'offline',
      network: online ? input.network : null,
      ok: report.ok,
      checks: report.checks.map((c) => ({ name: c.name, result: c.result, detail: String(c.detail) })),
    },
    summary: `${report.ok ? 'PASS' : 'FAIL'}: ${online ? 'online' : 'offline'}, ${report.checks.length} checks, ${count('fail')} failed, ${count('warn')} warned${online ? '' : ' (offline means self-consistent, not true)'}`,
  };
}
