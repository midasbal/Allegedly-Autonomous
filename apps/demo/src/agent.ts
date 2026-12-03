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
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  MAX_PRESENTATION_BYTES,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
  parseAdvert,
  preflight,
  presentationSha256,
  readerFromEnv,
  type ChainReader,
  type TrustedModules,
  type VerdictV2,
} from '@allegedly-autonomous/core';
import { RECEIPT_HEADER } from '@allegedly-autonomous/gate';
import { NETWORK } from './config.js';
import { readKeyFile } from './key-file.js';
import { UPLOAD_PATH } from './seller.js';

export interface AgentOptions {
  /** The paid URL to call. */
  url: string;
  /** The path of the payer key file (0x-prefixed 32-byte hex). */
  keyFile: string;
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
  const account = privateKeyToAccount(await readKeyFile(options.keyFile, 'payer'));
  const max = options.maxAmount ?? 10_000n;
  const client = new x402Client();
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
  // The preflight: an x402 client extension. x402 runs its hook only when the seller declared the key, and before it creates
  // (and so before it signs) any payload. The hook can only abort: it never edits the requirements or the payload.
  const mode = options.preflight ?? 'auto';
  const report: PreflightReport = { mode, advertised: false, ran: false, refused: false };
  // One extension holds both the preflight hook and the attestation: x402 keeps one extension per key.
  let preflightHooks: ClientExtensionHooks | undefined;
  if (mode === 'auto') {
    let reader = options.reader;
    const publicKey = bytesToHex(compressPublicKey(hexToBytes(account.publicKey)));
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
          const result = await preflight({
            reader,
            advert: parsed.advert,
            publicKey,
            payment: {
              network: chosen.network,
              asset: chosen.asset,
              payTo: chosen.payTo,
              value: chosen.amount,
            },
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
  }
  const attestation: NonNullable<AgentOutcome['attestation']> = {
    sha256: presentation === undefined ? null : presentationSha256(presentation),
    sent: false,
  };
  const enrichPaymentPayload =
    presentation === undefined
      ? undefined
      : async (payload: PaymentPayload, required: PaymentRequired): Promise<PaymentPayload> => {
          const declared = parseAdvert(required.extensions?.[ACCOUNTABILITY_EXTENSION_KEY]);
          if (!declared.ok || declared.advert.attestation === undefined) {
            attestation.why = 'the seller did not ask for an attestation';
            return payload;
          }
          try {
            const url = new URL(UPLOAD_PATH, options.url);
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
              [ACCOUNTABILITY_EXTENSION_KEY]: { attestation: { sha256: attestation.sha256 } },
            },
          };
        };
  if (preflightHooks !== undefined || enrichPaymentPayload !== undefined)
    client.registerExtension({
      key: ACCOUNTABILITY_EXTENSION_KEY,
      ...(preflightHooks ? { hooks: preflightHooks } : {}),
      ...(enrichPaymentPayload ? { enrichPaymentPayload } : {}),
    });
  const paying = wrapFetchWithPayment(options.fetch ?? globalThis.fetch, client);
  let response: Response;
  try {
    response = await paying(options.url, { method: 'GET', redirect: 'error' });
  } catch (error) {
    // Aborted by the preflight: nothing was signed and nothing was sent to the facilitator. Any other failure is thrown on.
    if (!report.refused) throw error;
    return {
      status: 0,
      ok: false,
      receiptId: null,
      settlement: null,
      body: { error: 'preflight_refused', reason: describeRefusal(report.verdict!) },
      preflight: report,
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
  return {
    status: response.status,
    ok: response.ok,
    receiptId: receipt !== null && RECEIPT_ID.test(receipt) ? receipt : null,
    settlement,
    body: await readBody(response),
    preflight: report,
    attestation,
  };
}
