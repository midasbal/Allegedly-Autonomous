import { createPublicClient, createWalletClient, custom, http, parseAbi } from 'viem';
import { baseSepolia } from 'viem/chains';
import { x402Client, wrapFetchWithPayment } from '@x402/fetch';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  parseAdvert,
  resolvePayee,
  type ChainReader,
  type PayeeResolution,
} from '@allegedly-autonomous/core';
import { API_BASE, BASE_SEPOLIA, BINDING_NAMESPACE, PAYMENT_AMOUNT } from './config';
import { callApi } from './api';
import { AppError, toAppError } from './errors';
import type { Eip1193 } from './metamask';

const PING = `${API_BASE}/api/ping`;
const RECEIPT_HEADER = 'x-allegedly-receipt';

export interface Requirement {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
}

export interface PaymentRequiredView {
  requirement: Requirement;
  /** The seller's advertisement of its gate, or null with the reason it could not be read. */
  advert: ReturnType<typeof parseAdvert> | null;
}

const absolute = (path: string): string =>
  typeof window === 'undefined' ? path : new URL(path, window.location.origin).toString();

/** Calls the paid route with no payment and reads the 402: what the seller asks, and what it says about its gate. */
export async function readPaymentRequired(fetchImpl: typeof fetch = fetch): Promise<PaymentRequiredView> {
  let response: Response;
  try {
    response = await fetchImpl(absolute(PING), { credentials: 'omit', cache: 'no-store' });
  } catch {
    throw new AppError('backend_unreachable');
  }
  if (response.status === 503) throw new AppError('chain_unavailable', 'the seller is still starting up');
  if (response.status !== 402) {
    const body = (await response.json().catch(() => ({}))) as { reason?: string };
    throw new AppError(body.reason ?? 'backend_unreachable', undefined, response.status);
  }
  const header = response.headers.get('payment-required');
  if (header === null) throw new AppError('backend_unreachable', 'the seller sent no payment requirement');
  const required = decodePaymentRequiredHeader(header);
  const accepted = required.accepts.find((a) => a.network === BINDING_NAMESPACE && a.scheme === 'exact');
  if (accepted === undefined)
    throw new AppError('network_not_served', 'the seller asks for a network this app does not pay on');
  const extension = (required.extensions as Record<string, unknown> | undefined)?.[
    ACCOUNTABILITY_EXTENSION_KEY
  ];
  return {
    requirement: {
      scheme: accepted.scheme,
      network: accepted.network,
      asset: accepted.asset,
      amount: accepted.amount,
      payTo: accepted.payTo,
    },
    advert: extension === undefined ? null : parseAdvert(extension),
  };
}

export interface PayeeView {
  /** What the seller advertised, if it could be read. */
  advertised: boolean;
  advertWhy?: string;
  resolution: PayeeResolution | null;
}

/** Who stands behind the address about to be paid: the seller's claim, resolved against the chain. */
export async function checkPayee(view: PaymentRequiredView, reader: ChainReader): Promise<PayeeView> {
  if (view.advert === null)
    return { advertised: false, advertWhy: 'the seller sent no advertisement of its gate', resolution: null };
  if (!view.advert.ok) return { advertised: false, advertWhy: view.advert.why, resolution: null };
  const resolution = await resolvePayee({
    reader,
    advert: view.advert.advert,
    network: view.requirement.network,
    payTo: view.requirement.payTo,
  });
  return { advertised: true, resolution };
}

/** The USDC the account holds on Base Sepolia, in atomic units (6 decimals), read from the public RPC. */
export async function usdcBalance(address: string): Promise<bigint> {
  const client = createPublicClient({ chain: baseSepolia, transport: http(BASE_SEPOLIA.rpc) });
  try {
    return await client.readContract({
      address: BASE_SEPOLIA.usdc,
      abi: parseAbi(['function balanceOf(address) view returns (uint256)']),
      functionName: 'balanceOf',
      args: [address as `0x${string}`],
    });
  } catch {
    throw new AppError('base_unreachable');
  }
}

export const formatUsdc = (atomic: bigint): string => {
  const whole = atomic / 1_000_000n;
  const fraction = (atomic % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return fraction === '' ? whole.toString() : `${whole}.${fraction}`;
};

export type PayStage = 'ask' | 'sign' | 'send';
export const PAY_STAGE_TEXT: Record<PayStage, string> = {
  ask: 'Asking the seller what it wants',
  sign: 'Waiting for you to sign the payment authorization in MetaMask',
  send: 'Sending the signed payment to the seller',
};

export interface PayOutcome {
  status: number;
  /** The receipt id the gate put on its answer (a refusal has one too). */
  receiptId: string | null;
  /** What the facilitator reports of the settlement, when it settled. */
  settlement: { transaction: string; network: string; payer: string | null } | null;
  /** The reason code of a refusal, as the seller gave it, when the payment was not accepted. */
  reason: string | null;
  body: unknown;
}

/**
 * Pays once. The official x402 client builds the EIP-3009 authorization (transferWithAuthorization over USDC) and MetaMask signs
 * it as typed data; the signed payment goes to the seller in PAYMENT-SIGNATURE through the site's forwarding. The client is
 * restricted to the one network, scheme, asset and amount this app is for. Returns what the seller answered, accepted or not.
 */
export async function pay(options: {
  provider: Eip1193;
  address: string;
  onStage?: (stage: PayStage) => void;
  fetchImpl?: typeof fetch;
}): Promise<PayOutcome> {
  const stage = options.onStage ?? (() => undefined);
  const base = options.fetchImpl ?? fetch;
  const wallet = createWalletClient({
    account: options.address as `0x${string}`,
    chain: baseSepolia,
    transport: custom(options.provider),
  });
  const signer = {
    address: options.address as `0x${string}`,
    signTypedData: (message: Parameters<typeof wallet.signTypedData>[0]) =>
      wallet.signTypedData({ ...message, account: options.address as `0x${string}` } as never),
  };
  const client = new x402Client();
  registerExactEvmScheme(client, {
    signer: signer as never,
    policies: [
      (_version, requirements) =>
        requirements.filter(
          (r) =>
            r.network === BINDING_NAMESPACE &&
            r.scheme === 'exact' &&
            r.asset.toLowerCase() === BASE_SEPOLIA.usdc.toLowerCase() &&
            /^[0-9]{1,30}$/.test(r.amount) &&
            BigInt(r.amount) <= PAYMENT_AMOUNT,
        ),
    ],
  });
  stage('ask');
  const observed: typeof fetch = async (input, init) => {
    const signed =
      new Headers(init?.headers).has('payment-signature') ||
      (input instanceof Request && input.headers.has('payment-signature'));
    stage(signed ? 'send' : 'ask');
    return base(input, init);
  };
  // the x402 client signs between the 402 and the retry: that is the moment MetaMask asks
  const signing = client.onBeforePaymentCreation?.(async () => void stage('sign'));
  void signing;
  const paying = wrapFetchWithPayment(observed, client);
  let response: Response;
  try {
    response = await paying(absolute(PING), { credentials: 'omit', cache: 'no-store' });
  } catch (error) {
    throw toAppError(error, 'backend_unreachable');
  }
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  const settled = response.headers.get('payment-response');
  let settlement: PayOutcome['settlement'] = null;
  if (settled !== null) {
    try {
      const decoded = decodePaymentResponseHeader(settled) as {
        success?: boolean;
        transaction?: string;
        network?: string;
        payer?: string;
      };
      if (decoded.success === true && typeof decoded.transaction === 'string')
        settlement = {
          transaction: decoded.transaction,
          network: decoded.network ?? BINDING_NAMESPACE,
          payer: decoded.payer ?? null,
        };
    } catch {
      settlement = null;
    }
  }
  return {
    status: response.status,
    receiptId: response.headers.get(RECEIPT_HEADER),
    settlement,
    reason: response.status === 200 ? null : reasonOf(body, response.headers.get('payment-required')),
    body,
  };
}

/** The reason code in a refusal: the seller's body (reason, verdict.reason, error), else the requirement's own error. */
export function reasonOf(body: unknown, requiredHeader: string | null): string | null {
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const verdict =
    typeof record['verdict'] === 'object' && record['verdict'] !== null
      ? (record['verdict'] as Record<string, unknown>)
      : {};
  for (const candidate of [record['reason'], verdict['reason'], record['error']])
    if (typeof candidate === 'string' && candidate !== '') return candidate;
  if (requiredHeader !== null) {
    try {
      const error = (decodePaymentRequiredHeader(requiredHeader) as { error?: unknown }).error;
      if (typeof error === 'string' && error !== '') return error;
    } catch {
      return null;
    }
  }
  return null;
}

/** The receipt the seller kept, by id. Null with a reason when it cannot be fetched. */
export async function fetchReceipt(id: string): Promise<unknown> {
  try {
    return (await callApi('GET', `receipts/${id}`)).body;
  } catch (error) {
    throw error instanceof AppError && error.status === 404 ? new AppError('receipt_unavailable') : error;
  }
}
