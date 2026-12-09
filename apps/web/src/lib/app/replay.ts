import {
  assertAnyReceiptShape,
  createSettlementChecker,
  replay,
  verifyBundleOnline,
  type ChainReader,
  type ReplayReport,
} from '@allegedly-autonomous/core';
import { BASE_SEPOLIA } from './config';
import { AppError } from './errors';

// The replay, in the browser, live from a Concordium node: every chain read the receipt recorded is made again at the same block
// and compared byte for byte, the verdict is derived again, and (when the receipt names a settlement) the Base Sepolia
// transaction is checked. The same `replay` the command line tool runs. No call goes through our service.

export type Parsed =
  { kind: 'receipt'; value: unknown } | { kind: 'bundle'; value: unknown } | { kind: 'unknown'; why: string };

/** Reads pasted text and says what it is. A bundle has a manifest and receipts; a receipt has an id and a body. */
export function classify(text: string): Parsed {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: 'unknown', why: 'That is not JSON.' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return { kind: 'unknown', why: 'That is not a receipt or a bundle.' };
  const record = value as Record<string, unknown>;
  if ('receipts' in record && 'manifest' in record) return { kind: 'bundle', value };
  if ('body' in record && 'id' in record) return { kind: 'receipt', value };
  return {
    kind: 'unknown',
    why: 'That JSON is neither a receipt (an id and a body) nor a bundle (a manifest and receipts).',
  };
}

export async function replayReceipt(receipt: unknown, reader: ChainReader): Promise<ReplayReport> {
  try {
    assertAnyReceiptShape(receipt);
  } catch (error) {
    throw new AppError('replay_failed', error instanceof Error ? error.message.slice(0, 200) : undefined);
  }
  try {
    return await replay(receipt, { reader, settlementChecker: createSettlementChecker(BASE_SEPOLIA.rpc) });
  } catch (error) {
    throw new AppError('replay_failed', error instanceof Error ? error.message.slice(0, 200) : undefined);
  }
}

export async function replayBundle(bundle: unknown, reader: ChainReader) {
  try {
    return await verifyBundleOnline(bundle, {
      reader,
      replayOptions: { settlementChecker: createSettlementChecker(BASE_SEPOLIA.rpc) },
    });
  } catch (error) {
    throw new AppError('replay_failed', error instanceof Error ? error.message.slice(0, 200) : undefined);
  }
}
