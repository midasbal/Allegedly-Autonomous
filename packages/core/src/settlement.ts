import { createPublicClient, http, keccak256, toHex } from 'viem';
import type { Hex, Settlement } from './types.js';

/** topic0 of the AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce) event of EIP-3009 tokens. */
export const AUTHORIZATION_USED_TOPIC = keccak256(toHex('AuthorizationUsed(address,bytes32)'));

export interface EvmLogLike {
  address: string;
  topics: readonly string[];
}

export interface EvmTxReceiptLike {
  status: string;
  logs: readonly EvmLogLike[];
}

export interface AuthorizationRef {
  asset: string;
  from: string;
  nonce: string;
}

export interface SettlementCheckResult {
  ok: boolean;
  detail: string;
}

const padAddress = (address: string): string => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;

/**
 * Pure check over a transaction receipt: the transaction succeeded and the token emitted
 * AuthorizationUsed for exactly this authorizer and nonce. This ties a settlement transaction to the
 * authorization whose signer was resolved.
 */
export function confirmAuthorizationUsed(
  tx: EvmTxReceiptLike,
  auth: AuthorizationRef,
): SettlementCheckResult {
  if (tx.status !== 'success') return { ok: false, detail: `transaction status is ${tx.status}` };
  const match = tx.logs.some(
    (log) =>
      log.address.toLowerCase() === auth.asset.toLowerCase() &&
      log.topics[0]?.toLowerCase() === AUTHORIZATION_USED_TOPIC.toLowerCase() &&
      log.topics[1]?.toLowerCase() === padAddress(auth.from) &&
      log.topics[2]?.toLowerCase() === auth.nonce.toLowerCase(),
  );
  return match
    ? { ok: true, detail: 'the token emitted AuthorizationUsed for this authorizer and nonce' }
    : { ok: false, detail: 'no AuthorizationUsed log matches this authorizer and nonce' };
}

export type SettlementChecker = (
  settlement: Settlement,
  auth: AuthorizationRef,
) => Promise<SettlementCheckResult>;

/** Builds a checker that fetches the settlement transaction receipt from an EVM JSON-RPC endpoint. */
export function createSettlementChecker(rpcUrl: string): SettlementChecker {
  const client = createPublicClient({ transport: http(rpcUrl) });
  return async (settlement, auth) => {
    try {
      const receipt = await client.getTransactionReceipt({ hash: settlement.transactionHash as Hex });
      return confirmAuthorizationUsed(receipt, auth);
    } catch (error) {
      return {
        ok: false,
        detail: `could not read the settlement transaction: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };
}
