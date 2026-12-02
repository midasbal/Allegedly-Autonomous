import { readFile, stat } from 'node:fs/promises';
import { privateKeyToAccount } from 'viem/accounts';
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from '@x402/fetch';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import type { Hex } from '@allegedly-autonomous/core';
import { RECEIPT_HEADER } from '@allegedly-autonomous/gate';
import { NETWORK } from './config.js';

export interface AgentOptions {
  /** The paid URL to call. */
  url: string;
  /** The path of the payer key file (0x-prefixed 32-byte hex). */
  keyFile: string;
  /** The most the agent will pay for one call, in atomic token units. Default 10000 (0.01 USDC). */
  maxAmount?: bigint;
  fetch?: typeof globalThis.fetch;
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
}

const MAX_RESPONSE_BYTES = 1_048_576;
/** Circle's test USDC on Base Sepolia, six decimals. The only asset the agent will pay in. */
const USDC_BASE_SEPOLIA = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const RECEIPT_ID = /^[0-9a-f]{64}$/;

async function loadKey(path: string): Promise<Hex> {
  let text: string;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 4096) throw new Error('unusable');
    text = (await readFile(path, 'utf8')).trim();
  } catch {
    throw new Error('the payer key file cannot be read');
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(text))
    throw new Error('the payer key file must hold one 0x-prefixed 32-byte hex key');
  return text as Hex;
}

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
  const account = privateKeyToAccount(await loadKey(options.keyFile));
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
  const paying = wrapFetchWithPayment(options.fetch ?? globalThis.fetch, client);
  const response = await paying(options.url, { method: 'GET', redirect: 'error' });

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
  };
}
