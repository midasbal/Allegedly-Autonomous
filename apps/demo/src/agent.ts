import { readFile } from 'node:fs/promises';
import { privateKeyToAccount } from 'viem/accounts';
import {
  x402Client,
  wrapFetchWithPayment,
  decodePaymentResponseHeader,
  type PaymentPayload,
  type PaymentRequired,
} from '@x402/fetch';
import type { ClientExtensionHooks } from '@x402/core/client';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import { ExactConcordiumScheme as ExactConcordiumClientScheme } from '@x402/concordium/exact/client';
import { AccountAddress, buildBasicAccountSigner } from '@concordium/web-sdk';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  MAX_PRESENTATION_BYTES,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
  isAgentLogEntry,
  parseAdvert,
  preflight,
  preflightNative,
  presentationSha256,
  readerFromEnv,
  resolvePayee,
  type AgentLogEntry,
  type AgentLogFields,
  type AgentOutcome as AgentLogOutcome,
  type ChainReader,
  type PayeeRead,
  type TrustedModules,
  type VerdictV2,
} from '@allegedly-autonomous/core';
import { FileChainLog, RECEIPT_HEADER } from '@allegedly-autonomous/gate';
import { CCD_NETWORK, NETWORK } from './config.js';
import { readCcdKeyFile, readKeyFile } from './key-file.js';
import { UPLOAD_PATH } from './seller.js';

/** What the agent pays with on the native Concordium rail: its registered agent wallet account and the asset it pays in. */
export interface AgentCcdOptions {
  /** The path of the wallet account's signing key (64 hex characters). */
  keyFile: string;
  /** The paying account: the agent's registered wallet. The seller refuses a payment from any other account. */
  address: string;
  /** The one asset the agent pays in: `CCD` (the default), or a protocol-level token id such as EUDemo. */
  asset?: string;
  /** The most the agent pays for one call, in the atomic units of that asset. Default 100000. */
  maxAmount?: bigint;
}

export interface AgentOptions {
  /** The paid URL to call. */
  url: string;
  /**
   * The rail the agent pays on. "evm" (the default): from its EVM key on Base Sepolia, as before. "ccd": from its agent wallet
   * account on Concordium, as a transaction the seller's facilitator sponsors; it needs `ccd` and `agentToken`, and then holds
   * no EVM key at all.
   */
  rail?: 'evm' | 'ccd';
  /** The native rail's account and asset. Needed with rail "ccd". */
  ccd?: AgentCcdOptions;
  /** The path of the payer key file (0x-prefixed 32-byte hex). Needed with rail "evm". */
  keyFile?: string;
  /** The most the agent will pay for one call, in atomic token units. Default 10000 (0.01 USDC). */
  maxAmount?: bigint;
  fetch?: typeof globalThis.fetch;
  /**
   * The preflight policy. "auto" (the default): when the seller advertises its accountability requirements (the x402
   * extension "allegedly-autonomous"), resolve this agent's own key against them at a finalized block BEFORE signing, and
   * refuse to sign if the seller's gate would refuse. "skip": never preflight, whatever the seller advertises.
   */
  preflight?: 'auto' | 'skip';
  /** The chain reader for the preflight. Default: the one the environment describes. */
  reader?: ChainReader;
  /** The modules this agent trusts to run the registries, for the preflight. Default: the configured set for the network. */
  trustedModules?: TrustedModules;
  /**
   * The path of the owner's attestation: a presentation as JSON (see `allegedly attest build`). When the seller asks for one,
   * the agent uploads it to the seller's POST /attestations and the payment names it by hash.
   */
  attestationFile?: string;
  /**
   * The agent's token id (16 hex characters). The upload names it, and the seller keeps the presentation only if the owner of
   * THAT agent anchored it. Needed with `attestationFile`.
   */
  agentToken?: string;
  /**
   * The agent's own append-only, hash-chained log (see agent-log.ts in the core package). With it, every payment attempt (a 402 the
   * agent was asked to pay) gets one entry, written durably before `runAgent` returns, and the file survives restarts: it is read
   * and verified every time it is opened, and an entry is only added to a chain that verifies. One agent writes one file; two
   * agents sharing a file are not supported. `allegedly audit` holds it against a seller's receipts.
   */
  logFile?: string;
  /**
   * What the agent does about WHO IT PAYS, before it signs. The seller advertises the agent that stands behind its payTo (the
   * `payee` of the extension); the agent checks that claim against the payTo of the requirement it chose and against the chain,
   * at a finalized block. "off": no check. "record" (the default): check, say what it found in the outcome, and pay whatever
   * it found. "require": do not sign unless the payee is an Active agent of an owner. See spec/threat-model.md for what the
   * check does and does not prove.
   */
  payee?: PayeePolicy;
}

export type PayeePolicy = 'off' | 'record' | 'require';

/** What the agent found out about the payee. Present on every outcome. */
export interface PayeeReport {
  policy: PayeePolicy;
  /** The agent resolved the payee. False when the policy is "off", or when it could not read the chain (see `reason`). */
  checked: boolean;
  /** The payee is an Active agent of an owner and the claim holds. Only meaningful when `checked`. */
  accountable: boolean;
  /** "accountable", or why not: the gate's own reason, or a `payee_*` reason, or `chain_unreadable`. */
  reason: string;
  rail: 'evm' | 'native' | null;
  payTo: string | null;
  owner: string | null;
  token: string | null;
  namespace: string | null;
  block: { height: string; hash: string } | null;
  /** The contract reads it made, with their parameter and return bytes. */
  reads: PayeeRead[];
  /** The agent did not sign because of this (policy "require"). */
  refused: boolean;
}

/** What the preflight did. A preflight never changes what is signed: it only decides whether anything is. */
export interface PreflightReport {
  mode: 'auto' | 'skip';
  /** The seller declared the extension. */
  advertised: boolean;
  /** The agent resolved itself against the advertised policy. False when it could not (see `why`). */
  ran: boolean;
  /** What the seller's gate would decide on the chain state the preflight read. */
  verdict?: VerdictV2;
  block?: { height: string; hash: string };
  /** The agent did not sign because the gate would refuse. */
  refused: boolean;
  /** Why it did not run, in plain words, when it did not. */
  why?: string;
}

/** The reason a refused preflight gives, in the same words the seller's response uses. */
export function describeRefusal(verdict: VerdictV2): string {
  if (verdict.decision !== 'refuse') return 'accepted';
  const detail =
    'detail' in verdict ? (verdict.detail as { field?: string } | string | undefined) : undefined;
  const field =
    typeof detail === 'object' && detail !== null && typeof detail.field === 'string'
      ? `:${detail.field}`
      : '';
  return `aa_not_accountable:${verdict.reason}${field}`;
}

export interface AgentOutcome {
  status: number;
  /** True when the call returned 2xx. */
  ok: boolean;
  /** The id of the receipt the seller made, or null if the seller sent none. */
  receiptId: string | null;
  /** The settlement the seller's facilitator reported, if the response carried one. */
  settlement: { transaction: string; network: string; payer: string | null } | null;
  /** The response body: parsed JSON if it was JSON, otherwise a short text. */
  body: unknown;
  preflight: PreflightReport;
  /** What the agent found out about the payee it was about to pay. */
  payee: PayeeReport;
  /** What the agent did with an owner attestation. `sent` is true only when the seller kept it under the same hash. */
  attestation?: { sha256: string | null; sent: boolean; why?: string };
}

const MAX_RESPONSE_BYTES = 1_048_576;
/** Circle's test USDC on Base Sepolia, six decimals. The only asset the agent will pay in. */
const USDC_BASE_SEPOLIA = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const RECEIPT_ID = /^[0-9a-f]{64}$/;

/** Reads at most MAX_RESPONSE_BYTES, as the bytes arrive, so a seller that streams without end cannot fill memory. */
async function readBody(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > MAX_RESPONSE_BYTES) return { error: 'response_too_large' };
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      return { error: 'response_too_large' };
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text.slice(0, 500);
  }
}

/**
 * A minimal paying agent: it calls a paid URL and, if the seller answers 402, pays from its own EVM key on Base
 * Sepolia and calls again. It pays only on the demo network, only up to `maxAmount`, and never prints the key.
 */
export async function runAgent(options: AgentOptions): Promise<AgentOutcome> {
  const rail = options.rail ?? 'evm';
  const max = options.maxAmount ?? 10_000n;
  const client = new x402Client();
  // the EVM rail's key, or on the native rail none: an agent that pays natively holds no EVM key
  let account: ReturnType<typeof privateKeyToAccount> | undefined;
  if (rail === 'evm') {
    if (options.keyFile === undefined) throw new Error('the EVM rail needs keyFile');
    account = privateKeyToAccount(await readKeyFile(options.keyFile, 'payer'));
    registerExactEvmScheme(client, {
      signer: account,
      policies: [
        (_version, requirements) =>
          // The cap is in atomic units, so it only means 0.01 USDC for USDC: the asset is pinned too.
          requirements.filter(
            (r) =>
              r.network === NETWORK &&
              r.scheme === 'exact' &&
              r.asset.toLowerCase() === USDC_BASE_SEPOLIA &&
              /^[0-9]{1,30}$/.test(r.amount) &&
              BigInt(r.amount) <= max,
          ),
      ],
    });
  }
  if (rail === 'ccd') {
    if (options.ccd === undefined)
      throw new Error('the native rail needs ccd (the account, its key file and the asset)');
    if (options.agentToken === undefined || !/^[0-9a-f]{16}$/.test(options.agentToken))
      throw new Error('the native rail needs the agent token (16 hex characters): the payment names it');
    const ccd = options.ccd;
    const asset = ccd.asset ?? 'CCD';
    const cap = ccd.maxAmount ?? 100_000n;
    client.register(
      CCD_NETWORK,
      new ExactConcordiumClientScheme({
        accountAddress: AccountAddress.fromBase58(ccd.address),
        signer: buildBasicAccountSigner(await readCcdKeyFile(ccd.keyFile, 'wallet')),
      }),
    );
    // x402's own spend controls only know a few default assets, so the one asset this agent chose is allowed by name, with its cap
    // in atomic units. Nothing else is: the controls stay on.
    client.setSpendControls({
      allowedAssets: [{ network: CCD_NETWORK, asset, maxAmountPerPayment: cap.toString() }],
    });
    // the same pinning as the EVM rail: one network, one scheme, one asset the agent chose, a cap, and a fee payer that is an
    // account (it is the facilitator's own account: the agent never sends anything to it, it only names it as sponsor)
    client.registerPolicy((_version, requirements) =>
      requirements.filter(
        (r) =>
          r.network === CCD_NETWORK &&
          r.scheme === 'exact' &&
          r.asset === asset &&
          /^[0-9]{1,30}$/.test(r.amount) &&
          BigInt(r.amount) <= cap &&
          typeof r.extra?.['feePayer'] === 'string',
      ),
    );
  }
  // The preflight: an x402 client extension. x402 runs its hook only when the seller declared the key, and before it creates
  // (and so before it signs) any payload. The hook can only abort: it never edits the requirements or the payload.
  const mode = options.preflight ?? 'auto';
  const report: PreflightReport = { mode, advertised: false, ran: false, refused: false };
  // One extension holds both the preflight hook and the attestation: x402 keeps one extension per key.
  let preflightHooks: ClientExtensionHooks | undefined;
  if (mode === 'auto') {
    let reader = options.reader;
    const publicKey =
      account === undefined ? '' : bytesToHex(compressPublicKey(hexToBytes(account.publicKey)));
    preflightHooks = {
      onBeforePaymentCreation: async (declaration, context) => {
        report.advertised = true;
        const parsed = parseAdvert(declaration);
        if (!parsed.ok) {
          report.why = `the advertisement was not used: ${parsed.why}`;
          return undefined;
        }
        const chosen = context.selectedRequirements;
        try {
          reader ??= readerFromEnv(process.env);
          const payment = {
            network: chosen.network,
            asset: chosen.asset,
            payTo: chosen.payTo,
            value: chosen.amount,
          };
          // on the native rail the agent resolves its token and wallet, not a key: the same functions the gate uses
          const result =
            rail === 'ccd'
              ? await preflightNative({
                  reader,
                  advert: parsed.advert,
                  sender: options.ccd!.address,
                  token: options.agentToken!,
                  payment,
                  ...(options.trustedModules ? { trustedModules: options.trustedModules } : {}),
                })
              : await preflight({
                  reader,
                  advert: parsed.advert,
                  publicKey,
                  payment,
                  ...(options.trustedModules ? { trustedModules: options.trustedModules } : {}),
                });
          if (!result.ran) {
            report.why = result.why;
            return undefined;
          }
          report.ran = true;
          report.verdict = result.verdict;
          report.block = result.block;
          if (result.verdict.decision === 'refuse') {
            report.refused = true;
            return { abort: true as const, reason: describeRefusal(result.verdict) };
          }
        } catch {
          // The preflight is a courtesy and the seller's gate is the enforcement: a chain that cannot be read now does not stop the payment
          report.why = 'the preflight could not read the chain, so it did not run';
        }
        return undefined;
      },
    };
  }

  // The owner attestation. The presentation is 6.6 KB with three statements, and in the PAYMENT-SIGNATURE header it made 12.9 KB
  // (measured), so the agent uploads it to the seller, before it signs, and the payment carries only its SHA-256. Only when
  // the seller declared the extension and asked for an attestation, and only if the upload is acknowledged under the same hash.
  let presentation: unknown;
  if (options.attestationFile !== undefined) {
    const text = await readFile(options.attestationFile, 'utf8');
    if (text.length > MAX_PRESENTATION_BYTES * 2) throw new Error('the attestation file is too large');
    presentation = JSON.parse(text) as unknown;
    if (options.agentToken === undefined || !/^[0-9a-f]{16}$/.test(options.agentToken))
      throw new Error(
        'an attestation needs the agent token (agentToken, 16 hex characters): the upload names it',
      );
  }
  const attestation: NonNullable<AgentOutcome['attestation']> = {
    sha256: presentation === undefined ? null : presentationSha256(presentation),
    sent: false,
  };
  // On the native rail the payment names its agent: there is no key to look it up by. The claim is added to every native payment
  // (whether or not the seller advertised anything) and is only believed if the sender is the agent's registered wallet.
  const withClaim = (payload: PaymentPayload): PaymentPayload =>
    rail !== 'ccd'
      ? payload
      : {
          ...payload,
          extensions: {
            ...payload.extensions,
            [ACCOUNTABILITY_EXTENSION_KEY]: {
              ...(payload.extensions?.[ACCOUNTABILITY_EXTENSION_KEY] as object | undefined),
              agentToken: options.agentToken,
            },
          },
        };
  const enrichPaymentPayload =
    presentation === undefined && rail !== 'ccd'
      ? undefined
      : async (payload: PaymentPayload, required: PaymentRequired): Promise<PaymentPayload> => {
          payload = withClaim(payload);
          if (presentation === undefined) return payload;
          const declared = parseAdvert(required.extensions?.[ACCOUNTABILITY_EXTENSION_KEY]);
          if (!declared.ok || declared.advert.attestation === undefined) {
            attestation.why = 'the seller did not ask for an attestation';
            return payload;
          }
          try {
            const url = new URL(`${UPLOAD_PATH}/${options.agentToken}`, options.url);
            const sent = await (options.fetch ?? globalThis.fetch)(url, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(presentation),
              redirect: 'error',
            });
            const answer = (await readBody(sent)) as { sha256?: unknown };
            if (sent.status !== 201 || answer.sha256 !== attestation.sha256) {
              attestation.why = `the seller did not keep the attestation (status ${sent.status})`;
              return payload;
            }
          } catch {
            attestation.why = 'the attestation could not be uploaded';
            return payload;
          }
          attestation.sent = true;
          return {
            ...payload,
            extensions: {
              ...payload.extensions,
              [ACCOUNTABILITY_EXTENSION_KEY]: {
                // (what is already there, such as the native rail's agent token, stays)
                ...(payload.extensions?.[ACCOUNTABILITY_EXTENSION_KEY] as object | undefined),
                attestation: { sha256: attestation.sha256 },
              },
            },
          };
        };
  // The payee check. A global hook of the x402 client, so it runs before every payment is created and signed, whether or not the
  // seller declared the extension (a seller that declares nothing has no accountable payee, and "require" must refuse it).
  const payeePolicy = options.payee ?? 'record';
  const payee: PayeeReport = {
    policy: payeePolicy,
    checked: false,
    accountable: false,
    reason: payeePolicy === 'off' ? 'not_checked' : 'no_payment_was_created',
    rail: null,
    payTo: null,
    owner: null,
    token: null,
    namespace: null,
    block: null,
    reads: [],
    refused: false,
  };
  // What this run is about to pay, for the agent's own log: set by the same hook, whatever the payee policy is.
  const attempt: {
    seen402: boolean;
    requirement?: { network: string; asset: string; amount: string; payTo: string };
  } = { seen402: false };
  {
    let payeeReader = options.reader;
    client.onBeforePaymentCreation(async (context) => {
      const chosen = context.selectedRequirements;
      attempt.requirement = {
        network: chosen.network,
        asset: chosen.asset,
        amount: chosen.amount,
        payTo: chosen.payTo,
      };
      if (payeePolicy === 'off') return undefined;
      payee.payTo = chosen.payTo;
      payee.rail = chosen.network.startsWith('ccd:') ? 'native' : 'evm';
      const parsed = parseAdvert(context.paymentRequired.extensions?.[ACCOUNTABILITY_EXTENSION_KEY]);
      if (!parsed.ok) {
        // no advertisement, or one this agent cannot read: there is no claim about who is paid
        payee.checked = true;
        payee.reason = 'payee_not_advertised';
      } else {
        try {
          payeeReader ??= readerFromEnv(process.env);
          const resolved = await resolvePayee({
            reader: payeeReader,
            advert: parsed.advert,
            network: chosen.network,
            payTo: chosen.payTo,
            ...(options.trustedModules ? { trustedModules: options.trustedModules } : {}),
          });
          payee.checked = true;
          payee.accountable = resolved.accountable;
          payee.reason = resolved.reason;
          payee.owner = resolved.owner;
          payee.token = resolved.token;
          payee.namespace = resolved.namespace;
          payee.block = resolved.block;
          payee.reads = resolved.reads;
        } catch {
          payee.reason = 'chain_unreadable';
        }
      }
      if (payeePolicy === 'require' && !(payee.checked && payee.accountable)) {
        payee.refused = true;
        return { abort: true as const, reason: `payee_not_accountable:${payee.reason}` };
      }
      return undefined;
    });
  }
  if (preflightHooks !== undefined || enrichPaymentPayload !== undefined)
    client.registerExtension({
      key: ACCOUNTABILITY_EXTENSION_KEY,
      ...(preflightHooks ? { hooks: preflightHooks } : {}),
      ...(enrichPaymentPayload ? { enrichPaymentPayload } : {}),
    });
  const baseFetch = options.fetch ?? globalThis.fetch;
  const observedFetch: typeof globalThis.fetch = async (input, init) => {
    const answer = await baseFetch(input, init);
    if (answer.status === 402) attempt.seen402 = true;
    return answer;
  };
  const paying = wrapFetchWithPayment(observedFetch, client);

  // The agent's own log. A payment attempt (a 402 the agent was asked to pay, whether it signed or declined to) gets an entry,
  // written, durably, BEFORE this function returns: so a seller that later leaves the receipt out cannot also remove the agent's
  // record of what it was told and what it paid. A run that never met a 402 (a free route) makes no entry.
  const sellerOrigin = new URL(options.url).origin;
  const payer = rail === 'ccd' ? (options.ccd?.address ?? null) : (account?.address ?? null);
  const writeLog = async (
    outcome: AgentLogOutcome,
    seen: { receiptId: string | null; settlementTx: string | null },
  ): Promise<void> => {
    if (options.logFile === undefined || !attempt.seen402) return;
    const requirement = attempt.requirement;
    let log: FileChainLog<AgentLogEntry> | undefined;
    try {
      // opening reads and verifies the whole log: a log that does not verify is not appended to
      log = await FileChainLog.open<AgentLogEntry>(options.logFile, isAgentLogEntry);
      await log.append({
        sellerOrigin,
        receiptIdHeader: seen.receiptId,
        settlementTx: seen.settlementTx,
        rail: requirement === undefined ? null : requirement.network.startsWith('ccd:') ? 'ccd' : 'evm',
        payer: requirement === undefined ? null : payer,
        payTo: requirement?.payTo ?? null,
        amount: requirement?.amount ?? null,
        asset: requirement?.asset ?? null,
        block: payee.block ?? report.block ?? null,
        payeeCheck: {
          policy: payee.policy,
          checked: payee.checked,
          accountable: payee.accountable,
          reason: payee.reason.slice(0, 200),
          owner: payee.owner,
          token: payee.token,
          namespace: payee.namespace,
          block: payee.block,
        },
        outcome,
      } satisfies AgentLogFields);
    } catch (error) {
      throw new Error(
        `the agent log could not be written (${error instanceof Error ? error.message.slice(0, 120) : 'error'}); the payment, if there was one, went ahead: receipt ${seen.receiptId ?? 'none'}, settlement ${seen.settlementTx ?? 'none'}`,
      );
    } finally {
      await log?.close();
    }
  };

  let response: Response;
  try {
    response = await paying(options.url, { method: 'GET', redirect: 'error' });
  } catch (error) {
    // Aborted by the preflight: nothing was signed and nothing was sent to the facilitator. Any other failure is thrown on.
    if (payee.refused) {
      await writeLog('payee_refused', { receiptId: null, settlementTx: null });
      return {
        status: 0,
        ok: false,
        receiptId: null,
        settlement: null,
        body: { error: 'payee_refused', reason: `payee_not_accountable:${payee.reason}` },
        preflight: report,
        payee,
        attestation,
      };
    }
    if (!report.refused) {
      await writeLog(attempt.requirement === undefined ? 'no_acceptable_requirement' : 'failed', {
        receiptId: null,
        settlementTx: null,
      });
      throw error;
    }
    await writeLog('preflight_refused', { receiptId: null, settlementTx: null });
    return {
      status: 0,
      ok: false,
      receiptId: null,
      settlement: null,
      body: { error: 'preflight_refused', reason: describeRefusal(report.verdict!) },
      preflight: report,
      payee,
      attestation,
    };
  }

  const receipt = response.headers.get(RECEIPT_HEADER);
  const settled = response.headers.get('payment-response') ?? response.headers.get('x-payment-response');
  let settlement: AgentOutcome['settlement'] = null;
  if (settled !== null) {
    try {
      const decoded = decodePaymentResponseHeader(settled) as {
        success?: boolean;
        transaction?: string;
        network?: string;
        payer?: string;
      };
      if (
        decoded.success === true &&
        typeof decoded.transaction === 'string' &&
        typeof decoded.network === 'string'
      ) {
        settlement = {
          transaction: decoded.transaction,
          network: decoded.network,
          payer: decoded.payer ?? null,
        };
      }
    } catch {
      // A header that does not decode is treated as no settlement information.
    }
  }
  const receiptId = receipt !== null && RECEIPT_ID.test(receipt) ? receipt : null;
  await writeLog(response.ok ? 'paid' : 'seller_refused', {
    receiptId,
    settlementTx: settlement?.transaction ?? null,
  });
  return {
    status: response.status,
    ok: response.ok,
    receiptId,
    settlement,
    body: await readBody(response),
    preflight: report,
    payee,
    attestation,
  };
}
