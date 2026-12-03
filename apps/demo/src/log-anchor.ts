import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { credentials } from '@grpc/grpc-js';
import {
  AccountAddress,
  AccountTransactionType,
  DataBlob,
  TransactionExpiry,
  buildBasicAccountSigner,
  signTransaction,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import {
  REGISTER_DATA_MAX_BYTES,
  bytesToHex,
  encodeLogAnchor,
  parseAnchorRecord,
  type AnchorClaim,
  type AnchorRecord,
  type ReceiptLogEntry,
} from '@allegedly-autonomous/core';
import type { ReceiptLog } from '@allegedly-autonomous/gate';
import type { Logger } from './log.js';

// Anchoring the receipt log head on Concordium: one register-data transaction, from the seller's OWN account, that carries 81
// bytes (the tag aa-log/v1, the seller account, the seq, the head hash; see receipt-log.ts in the core package). It costs the
// seller the ordinary fee of a register-data transaction, paid by the account that sends it: nobody else pays for it. It runs on
// demand (the ops command) and, optionally, every N log entries (the seller). Each anchor is written to a local anchors file once
// the transaction is finalized: transaction hash, block, seq, head.

export interface AnchorSendResult {
  /** The bytes the transaction carries, as hex. */
  dataHex: string;
  /** What was sent, or null for a dry run. */
  sent: { txHash: string; block: string } | null;
}

export interface AnchorSender {
  /** The seller account that sends the anchors. */
  readonly address: string;
  /** Builds and signs the transaction; with `dryRun` nothing is sent. */
  send(claim: AnchorClaim, options?: { dryRun?: boolean }): Promise<AnchorSendResult>;
}

export function createAnchorSender(options: {
  address: string;
  keyHex: string;
  host: string;
  port: number;
  useTls: boolean;
}): AnchorSender {
  const node = new ConcordiumGRPCNodeClient(
    options.host,
    options.port,
    options.useTls ? credentials.createSsl() : credentials.createInsecure(),
  );
  const sender = AccountAddress.fromBase58(options.address);
  const signer = buildBasicAccountSigner(options.keyHex);
  return {
    address: options.address,
    async send(claim, sendOptions = {}) {
      if (claim.seller !== options.address) throw new Error('an anchor names the account that sends it');
      const bytes = encodeLogAnchor(claim);
      if (bytes.length > REGISTER_DATA_MAX_BYTES)
        throw new Error('an anchor is longer than register data may be');
      const nonce = await node.getNextAccountNonce(sender);
      const transaction = {
        type: AccountTransactionType.RegisterData,
        header: { expiry: TransactionExpiry.futureMinutes(10), nonce: nonce.nonce, sender },
        payload: { data: new DataBlob(bytes.slice().buffer) },
      };
      // signing builds and serializes the transaction, so a malformed one fails here, before anything is sent
      const signature = await signTransaction(transaction, signer);
      if (sendOptions.dryRun === true) return { dataHex: bytesToHex(bytes), sent: null };
      const hash = await node.sendAccountTransaction(transaction, signature);
      const finalized = await node.waitForTransactionFinalization(hash, 120_000);
      const summary = finalized.summary;
      if (!summary) throw new Error('the transaction summary is missing');
      if (summary.type === 'accountTransaction' && summary.transactionType === 'failed')
        throw new Error(`the anchor transaction ${hash.toString()} failed`);
      return {
        dataHex: bytesToHex(bytes),
        sent: { txHash: hash.toString(), block: finalized.blockHash.toString() },
      };
    },
  };
}

/** Appends one anchor to the anchors file, durably. */
export async function appendAnchor(path: string, anchor: AnchorRecord): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const handle = await open(path, 'a', 0o600);
  try {
    await handle.appendFile(`${JSON.stringify(anchor)}\n`);
    await handle.datasync();
  } finally {
    await handle.close();
  }
}

export interface AnchorOutcome {
  claim: AnchorClaim;
  dataHex: string;
  record: AnchorRecord | null;
}

/**
 * Anchors a log head: sends the register-data transaction and, when it is finalized, records the anchor in the anchors file. A head
 * that is already the last anchored one is not anchored again. With `dryRun` the transaction is built and signed and nothing is sent.
 */
export async function anchorHead(options: {
  head: { seq: string; hash: string } | null;
  anchorsFile: string;
  sender: AnchorSender;
  /** The seq of the last anchor already in the file, if any. */
  lastAnchoredSeq?: string;
  dryRun?: boolean;
  now?: () => number;
}): Promise<AnchorOutcome | 'already_anchored' | 'empty_log'> {
  if (options.head === null) return 'empty_log';
  if (options.lastAnchoredSeq !== undefined && BigInt(options.lastAnchoredSeq) >= BigInt(options.head.seq))
    return 'already_anchored';
  const claim: AnchorClaim = {
    seller: options.sender.address,
    seq: options.head.seq,
    head: options.head.hash,
  };
  const result = await options.sender.send(claim, { dryRun: options.dryRun === true });
  if (result.sent === null) return { claim, dataHex: result.dataHex, record: null };
  const record: AnchorRecord = {
    txHash: result.sent.txHash,
    block: result.sent.block,
    seq: claim.seq,
    head: claim.head,
    seller: claim.seller,
    atUnix: String(Math.floor((options.now ?? Date.now)() / 1000)),
  };
  await appendAnchor(options.anchorsFile, record);
  return { claim, dataHex: result.dataHex, record };
}

/** The seq of the last anchor in a list of parsed anchors lines, or undefined. */
export function lastAnchoredSeq(lines: readonly unknown[]): string | undefined {
  let last: bigint | undefined;
  for (const raw of lines) {
    const anchor = parseAnchorRecord(raw);
    if (anchor !== null && (last === undefined || BigInt(anchor.seq) > last)) last = BigInt(anchor.seq);
  }
  return last === undefined ? undefined : last.toString();
}

/**
 * Anchors the head every `every` entries, from the seller. It never blocks the seller: it runs in the background, one anchor at a
 * time (an entry that arrives while one is being sent is covered by the next), and a failure is logged and not retried until the
 * next multiple.
 */
export function createAnchorScheduler(options: {
  every: number;
  log: ReceiptLog;
  anchorsFile: string;
  sender: AnchorSender;
  logger: Logger;
  initialLastSeq?: string;
}): { onEntry(entry: ReceiptLogEntry): void; idle(): Promise<void> } {
  let running: Promise<void> | null = null;
  let last = options.initialLastSeq;
  const run = async (): Promise<void> => {
    try {
      const outcome = await anchorHead({
        head: options.log.head(),
        anchorsFile: options.anchorsFile,
        sender: options.sender,
        ...(last !== undefined ? { lastAnchoredSeq: last } : {}),
      });
      if (typeof outcome === 'object' && outcome.record !== null) {
        last = outcome.record.seq;
        options.logger('info', 'log_anchored', {
          seq: outcome.record.seq,
          head: outcome.record.head,
          transaction: outcome.record.txHash,
          block: outcome.record.block,
        });
      }
    } catch (error) {
      options.logger('warn', 'log_anchor_failed', {
        message: error instanceof Error ? error.message.slice(0, 120) : 'error',
      });
    } finally {
      running = null;
    }
  };
  return {
    onEntry(entry) {
      if (BigInt(entry.seq) % BigInt(options.every) !== 0n || running !== null) return;
      running = run();
    },
    idle: async () => {
      while (running !== null) await running;
    },
  };
}
