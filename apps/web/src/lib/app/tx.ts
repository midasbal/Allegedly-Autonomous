import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  Energy,
  Parameter,
  ReceiveName,
  SequenceNumber,
  Transaction,
  TransactionExpiry,
} from '@concordium/web-sdk';
import type { ChainReader } from '@allegedly-autonomous/core';
import { callApi, type ApiAnswer, type SponsorInfo } from './api';
import type { NodeFacts } from './chain';
import { AppError } from './errors';

// A sponsored call, as the backend takes it (the backend notes, section 4 and 5). The order, and the form of the transaction, matter:
//   1. build the transaction UNSIGNED: version 1, the sponsor named in the header with ONE signature, the sender's signature count
//      declared in the header, the header numbers as INTEGERS, energy about twice what a dry run used (within the sponsor's cap)
//   2. POST /sponsor/challenge with the account and that transaction: a message to sign
//   3. the wallet signs the message (signMessage)
//   4. POST /sponsor/transaction with the signature and the same transaction: the transaction with the sponsor's signature on it
//   5. the wallet's sendSponsoredTransaction adds the sender's signature and submits it: the hash
//   6. POST /sponsor/report with the hash, so the sponsor's reservation becomes the real fee
//   7. wait for the transaction to be finalized

export interface UnsignedArgs {
  sender: string;
  sponsor: string;
  contract: { index: string; subindex: string };
  receiveName: string;
  parameterHex: string;
  energy: number;
  nonce: bigint;
  expiryEpochSeconds: number;
}

const bigintReplacer = (_k: string, v: unknown): unknown => (typeof v === 'bigint' ? v.toString() : v);

/**
 * The unsigned transaction as the backend takes it: the SDK's JSON of a version 1 update, with the header numbers as integers (the
 * SDK's own JSON writes some as strings, which the wallet's reader refuses). The sponsor is named with one signature.
 */
export function buildUnsignedTransaction(args: UnsignedArgs): Record<string, unknown> {
  // the sender's signature count is declared in the header by the builder's default of one; accounts that need more are refused
  // before this point (senderSignatureCount)
  const builder = Transaction.updateContract(
    {
      amount: CcdAmount.zero(),
      address: ContractAddress.create(BigInt(args.contract.index), BigInt(args.contract.subindex)),
      receiveName: ReceiveName.fromString(args.receiveName),
      message: Parameter.fromHexString(args.parameterHex),
    },
    Energy.create(BigInt(args.energy)),
  ).addMetadata({
    sender: AccountAddress.fromBase58(args.sender),
    nonce: SequenceNumber.create(args.nonce),
    expiry: TransactionExpiry.fromEpochSeconds(args.expiryEpochSeconds),
  });
  const built = builder.addSponsor(AccountAddress.fromBase58(args.sponsor), 1).build();
  const json = JSON.parse(JSON.stringify(Transaction.toJSON(built as never), bigintReplacer)) as {
    header: Record<string, unknown>;
  };
  for (const field of ['nonce', 'expiry', 'executionEnergyAmount', 'numSignatures'])
    json.header[field] = Number(json.header[field]);
  return json as Record<string, unknown>;
}

/** About twice what a dry run used, within the sponsor's cap for that call and never below 1000 (the sponsor's reservation follows it). */
export const signedEnergy = (used: number, cap: number): number =>
  Math.min(cap, Math.max(1000, Math.ceil(used * 2)));

export type Stage =
  | 'prepare'
  | 'dry_run'
  | 'challenge'
  | 'sign_request'
  | 'sponsor_signs'
  | 'wallet_approve'
  | 'report'
  | 'finalize';

export const STAGE_TEXT: Record<Stage, string> = {
  prepare: 'Reading your account’s next nonce from a Concordium node',
  dry_run: 'Asking a node to dry-run the call, to size the energy',
  challenge: 'Asking the sponsor for a request to sign',
  sign_request: 'Waiting for you to sign the request in your Concordium wallet',
  sponsor_signs: 'The sponsor is checking and signing',
  wallet_approve: 'Waiting for you to approve the transaction in your Concordium wallet',
  report: 'Telling the sponsor which transaction was sent',
  finalize: 'Waiting for the transaction to finalize on Concordium',
};

export interface SponsoredDeps {
  info: SponsorInfo;
  sender: string;
  reader: Pick<
    ChainReader,
    'finalizedBlock' | 'moduleRefAt' | 'encodeParameter' | 'transactionByHash' | 'accountKeys'
  >;
  facts: NodeFacts;
  api?: typeof callApi;
  wallet: {
    signMessage(account: string, message: string): Promise<unknown>;
    /** `transaction` is the sponsor's JSON; the wallet module reads it as a signable transaction. No schema argument. */
    sendSponsored(account: string, transaction: unknown): Promise<string>;
  };
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** `detail` is the transaction hash with the `report` stage, and the seconds waited (as text) with `finalize`. */
  onStage?: (stage: Stage, detail?: string) => void;
  /** How long a transaction is valid for, in seconds (the sponsor allows up to ten minutes). Default 360. */
  validForSeconds?: number;
}

export interface SponsoredCall {
  contractName: 'CIS-8' | 'CIS-8004';
  entrypoint: string;
  /** The parameter as the module schema reads it (JSON). */
  json: unknown;
  /** The agent token, for a revoke. */
  tokenId?: string;
}

export interface SponsoredResult {
  transaction: string;
  block: string | null;
  costMicroCcd: string | null;
  reservationId: string;
  /** A problem reporting the fee back to the sponsor. It does not affect the transaction. */
  reportNote: string | null;
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** How many times the report is tried in all, and the wait after each failed try (the last wait is repeated). About 65 s in all. */
export const REPORT_ATTEMPTS = 8;
export const REPORT_BACKOFF_MS: readonly number[] = [2000, 3000, 5000, 8000, 12000, 15000, 20000];

/**
 * Whether a failed report is worth trying again: a 503 (the sponsor could not read the chain just now, or an error of its own), an
 * unreachable or slow service. Not a refusal that a repeat cannot change: 400, 403 (the report does not match), 404 (the
 * reservation is unknown: settled already, or expired), 429 (a rate limit: asking again faster makes it worse).
 */
export function isRetryableReport(error: unknown): boolean {
  if (!(error instanceof AppError)) return true;
  if (error.status === 503 || error.status === 502 || error.status === 504) return true;
  return (
    error.status === undefined &&
    (error.reason === 'backend_unreachable' || error.reason === 'backend_timeout')
  );
}

/** The number of signatures the account signs with: 1, or an AppError when the account needs several keys. */
async function senderSignatureCount(deps: SponsoredDeps, blockHash: string): Promise<number> {
  const keys =
    deps.reader.accountKeys === undefined ? null : await deps.reader.accountKeys(deps.sender, blockHash);
  if (keys === null) throw new AppError('account_unknown');
  const credentials = Object.values(keys.credentials);
  if (credentials.length !== 1 || credentials[0]?.threshold !== 1) throw new AppError('concordium_multisig');
  return 1;
}

export async function runSponsoredCall(deps: SponsoredDeps, call: SponsoredCall): Promise<SponsoredResult> {
  const api = deps.api ?? callApi;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const stage = deps.onStage ?? (() => undefined);
  const name = `${call.contractName}.${call.entrypoint}`;
  const allowed = deps.info.calls[name];
  if (allowed === undefined) throw new AppError('entrypoint_not_allowed', name);
  const contract = deps.info.registries[allowed.registry];

  stage('prepare');
  const block = await deps.reader.finalizedBlock();
  await senderSignatureCount(deps, block.hash);
  const moduleRef = await deps.reader.moduleRefAt(contract, block.hash);
  const parameterHex = await deps.reader.encodeParameter({
    moduleRef,
    contractName: call.contractName,
    entrypoint: call.entrypoint,
    blockHash: block.hash,
    json: call.json,
  });
  const nonce = await deps.facts.nextNonce(deps.sender);

  stage('dry_run');
  const used = await deps.facts.dryRunEnergy({
    contract,
    receiveName: name,
    parameterHex,
    invoker: deps.sender,
    blockHash: block.hash,
  });
  const energy = signedEnergy(used, allowed.maxExecutionEnergy);

  const transaction = buildUnsignedTransaction({
    sender: deps.sender,
    sponsor: deps.info.sponsor,
    contract,
    receiveName: name,
    parameterHex,
    energy,
    nonce,
    expiryEpochSeconds: Math.floor(now() / 1000) + (deps.validForSeconds ?? 360),
  });
  const claim = call.tokenId === undefined ? {} : { tokenId: call.tokenId };

  stage('challenge');
  const challenge = (
    await api<{ challengeId: string; message: string }>('POST', 'sponsor/challenge', {
      account: deps.sender,
      transaction,
      ...claim,
    })
  ).body;

  stage('sign_request');
  const signature = await deps.wallet.signMessage(deps.sender, challenge.message);

  stage('sponsor_signs');
  const sponsored = (
    await api<{ transaction: unknown; reservationId: string }>('POST', 'sponsor/transaction', {
      challengeId: challenge.challengeId,
      signature,
      transaction,
      ...claim,
    })
  ).body;

  // the sponsor's JSON goes to the wallet as it came back: the wallet module reads it with Transaction.signableFromJSON, and calls
  // sendSponsoredTransaction(AccountAddress, signable) with no schema
  stage('wallet_approve');
  const hash = await deps.wallet.sendSponsored(deps.sender, sponsored.transaction);

  // the report stage carries the transaction hash: the wallet has submitted it, and the page can name it and link the explorer
  stage('report', hash);

  // The report tells the sponsor which transaction was submitted, so that its reservation becomes the real fee. It never blocks the
  // visitor and never fails the step: the first try is made at once, and then, in step with the wait for finalization below (one
  // loop, no second timer), a try is repeated when its wait is over, up to REPORT_ATTEMPTS in all. It is repeated for what a later
  // try can change: a "pending" answer (202: the sponsor's node does not have the transaction in a final block yet, which is normal
  // right after the wallet submitted it through its own node) and a 503 or an unreachable service. It stops at once for what a
  // repeat cannot change (the reservation is unknown, the report does not match, a rate limit, a malformed request). The sponsor
  // takes a repeated report as the first was, so repeating is safe. If it never gets through, the sponsor settles the reservation
  // itself after the transaction's expiry.
  let reportNote: string | null = null;
  let reportDone = false;
  let reportAttempts = 0;
  let reportAfter = now();
  const report = async (force = false): Promise<void> => {
    if (reportDone || reportAttempts >= REPORT_ATTEMPTS || (!force && now() < reportAfter)) return;
    reportAttempts += 1;
    const wait = REPORT_BACKOFF_MS[Math.min(reportAttempts - 1, REPORT_BACKOFF_MS.length - 1)] ?? 20_000;
    try {
      const answer: ApiAnswer<{ status: string }> = await api('POST', 'sponsor/report', {
        reservationId: sponsored.reservationId,
        transaction: hash,
      });
      if (answer.status === 200) {
        reportDone = true;
        reportNote = null;
        return;
      }
      reportNote = 'the sponsor did not have the transaction in a final block yet';
      reportAfter = now() + wait;
    } catch (error) {
      reportNote = error instanceof AppError ? error.reason : 'the fee could not be reported';
      if (isRetryableReport(error)) reportAfter = now() + wait;
      else reportDone = true;
    }
    if (!reportDone && reportAttempts >= REPORT_ATTEMPTS)
      reportNote = `${reportNote ?? 'not reported'} (given up after ${REPORT_ATTEMPTS} tries; the sponsor settles it after the transaction's expiry)`;
  };
  await report(true);

  stage('finalize', '0');
  const started = now();
  for (;;) {
    await report();
    const found =
      deps.reader.transactionByHash === undefined
        ? null
        : await deps.reader.transactionByHash(hash).catch(() => null);
    if (found !== null && found.finalized) {
      if (!found.success) throw new AppError('transaction_failed_on_chain', hash);
      // the transaction is final: one more try, at once, for a report still waiting (no wait added to the step)
      await report(true);
      return {
        transaction: hash,
        block: found.blockHash,
        costMicroCcd: found.cost,
        reservationId: sponsored.reservationId,
        reportNote,
      };
    }
    const waited = Math.round((now() - started) / 1000);
    if (waited > 150) throw new AppError('finalization_timeout', hash);
    stage('finalize', found === null ? `${waited}` : `in a block, ${waited}`);
    await sleep(2500);
  }
}
