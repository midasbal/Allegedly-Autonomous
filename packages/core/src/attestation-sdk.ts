import {
  AccountCredentialDID,
  BlockHash,
  ConcordiumHdWallet,
  CredentialRegistrationId,
  CredentialStatus,
  VerifiableCredentialV1,
  VerifiablePresentationV1,
  VerificationRequestV1,
  createAccountCommitmentInputWithHdWallet,
  type ConcordiumGRPCClient,
  type CryptographicParameters,
} from '@concordium/web-sdk';
import { ChainReadError } from './chain/pacer.js';
import type { BlockInfo, ChainReader, CredentialAccountRecord } from './chain/reader.js';
import {
  ATTESTATION_CONNECTION_ID,
  ATTESTATION_CONTEXT_STRING,
  attestationNonce,
  dayNumber,
  evaluateAttestation,
  latestBirthForAge,
  normalizeStatement,
  type AttestationDecoded,
  type AttestationRequirement,
  type ContextBlockFacts,
  type CredentialStatusName,
  type ProofFacts,
  type StatementRequirement,
} from './attestation.js';
import { bytesToHex, hexToBytes } from './bytes.js';
import { canonicalHash } from './canonical-json.js';
import type { ReceiptNodeReadV2 } from './types-v2.js';

// Reading the chain for an attestation and verifying its proof, with the Concordium SDK as the verifier.
//
// The SDK's `getPublicData` and `verify` are used as they are. `getPublicData` asks a node for the credential's account and
// the block's slot time; here it is given a small stand-in for the node that answers from OUR reader at the pinned block, so
// every read goes through the same pinned, paced, failover-aware reader as the registry reads, and every read is one a receipt
// can record. `verify` is offline and has no clock: the credential's status is computed by `getPublicData` against the slot
// time of the block it is given and comes back beside the result, so the gate requires it explicitly.

export type ConcordiumNetworkName = 'Testnet' | 'Mainnet';

const HEX64 = /^[0-9a-f]{64}$/;
const HEX96 = /^[0-9a-f]{96}$/;
const hashOf = (value: unknown): string => canonicalHash(value);

/** The block's slot time and the credential's account, in the form the SDK reads them, answered from what the reader read. */
function nodeStandIn(account: CredentialAccountRecord | null, slotTime: string): ConcordiumGRPCClient {
  const standIn = {
    getAccountInfo: () => {
      if (account === null) return Promise.reject(new Error('account not found'));
      return Promise.resolve({
        accountAddress: { address: account.accountAddress },
        accountCredentials: {
          0: {
            v: 0,
            value: {
              type: 'normal',
              contents: {
                credId: account.credId,
                ipIdentity: account.ipIdentity,
                policy: { createdAt: account.createdAt, validTo: account.validTo },
                commitments: { cmmAttributes: account.commitments },
              },
            },
          },
        },
      });
    },
    getBlockInfo: () => Promise.resolve({ blockSlotTime: new Date(slotTime) }),
  };
  return standIn as unknown as ConcordiumGRPCClient;
}

const statusName = (status: CredentialStatus): CredentialStatusName | null =>
  status === CredentialStatus.Active
    ? 'Active'
    : status === CredentialStatus.NotActivated
      ? 'NotActivated'
      : status === CredentialStatus.Expired
        ? 'Expired'
        : null;

const failed = (why: NonNullable<ProofFacts['why']>, partial: Partial<ProofFacts> = {}): ProofFacts => ({
  verified: false,
  why,
  credId: null,
  account: null,
  status: null,
  nonce: null,
  resourceId: null,
  contextBlockHash: null,
  statements: [],
  ...partial,
});

const contextText = (context: unknown): string | null => {
  if (typeof context === 'string') return context;
  if (context instanceof Uint8Array) return bytesToHex(context);
  if (
    typeof context === 'object' &&
    context !== null &&
    typeof (context as { toString?: unknown }).toString === 'function'
  ) {
    const text = String(context);
    return text === '[object Object]' ? null : text;
  }
  return null;
};

/**
 * Whether a value parses as a verifiable presentation with one account credential. No chain read and no proof check: it is
 * what a seller asks before it keeps an upload, so it never stores something that is not shaped like a presentation.
 */
export function looksLikePresentation(value: unknown): boolean {
  try {
    const p = VerifiablePresentationV1.fromJSON(value as VerifiablePresentationV1.JSON);
    return (
      p.verifiableCredential.length === 1 &&
      VerifiableCredentialV1.isAccountCredential(p.verifiableCredential[0]!)
    );
  } catch {
    return false;
  }
}

export interface ChainFacts {
  proof: ProofFacts;
  contextBlock: ContextBlockFacts | null;
  /** The node reads that were made, in order, in the form a receipt records. */
  nodeReads: ReceiptNodeReadV2[];
}

/**
 * Reads what a presentation needs from the chain at the pinned block and verifies it with the SDK. A failure to READ the
 * chain throws a ChainReadError (the resolution then fails closed as chain_read_failed). A presentation that is malformed,
 * wrong, or about a credential the node does not know is an ordinary outcome: it comes back as `verified: false`.
 */
export async function readChainFacts(args: {
  reader: ChainReader;
  presentation: unknown;
  /** The pinned block. Every read is made at it, and the credential's status is judged at its slot time. */
  block: BlockInfo;
  network: ConcordiumNetworkName;
}): Promise<ChainFacts> {
  const { reader, block } = args;
  const nodeReads: ReceiptNodeReadV2[] = [];
  if (reader.accountByCredId === undefined || reader.cryptographicParameters === undefined)
    throw new ChainReadError(
      'unexpected_shape',
      'this reader cannot read account credentials, so an attestation cannot be checked',
    );

  let presentation: VerifiablePresentationV1.Type;
  let credId: string;
  try {
    presentation = VerifiablePresentationV1.fromJSON(args.presentation as VerifiablePresentationV1.JSON);
    if (presentation.verifiableCredential.length !== 1)
      return { proof: failed('credential_count'), contextBlock: null, nodeReads };
    const credential = presentation.verifiableCredential[0]!;
    if (!VerifiableCredentialV1.isAccountCredential(credential))
      return { proof: failed('credential_count'), contextBlock: null, nodeReads };
    credId = AccountCredentialDID.fromJSON(credential.credentialSubject.id).credId.credId;
  } catch {
    return { proof: failed('unparseable'), contextBlock: null, nodeReads };
  }
  if (!HEX96.test(credId)) return { proof: failed('unparseable'), contextBlock: null, nodeReads };

  // the two reads at the pinned block, and a record of each
  const account = await reader.accountByCredId(credId, block.hash);
  nodeReads.push({ id: 'accountByCredId', blockHash: block.hash, credId, responseSha256: hashOf(account) });
  const parameters = await reader.cryptographicParameters(block.hash);
  nodeReads.push({
    id: 'cryptographicParameters',
    blockHash: block.hash,
    responseSha256: hashOf(parameters),
  });
  if (account === null)
    return { proof: failed('credential_not_found', { credId }), contextBlock: null, nodeReads };

  let verified: ReturnType<typeof VerifiablePresentationV1.verify>;
  let status: CredentialStatusName | null;
  try {
    const publicData = await VerifiablePresentationV1.getPublicData(
      presentation,
      nodeStandIn(account, block.slotTime),
      args.network,
      BlockHash.fromHexString(block.hash),
    );
    if (publicData.length !== 1)
      return { proof: failed('credential_count', { credId }), contextBlock: null, nodeReads };
    status = statusName(publicData[0]!.status);
    verified = VerifiablePresentationV1.verify(
      presentation,
      parameters as unknown as CryptographicParameters,
      publicData.map((d) => d.inputs),
    );
  } catch (error) {
    // the SDK throws for a network that is not the chain's, and for a credential it cannot use; the text is not recorded
    const text = error instanceof Error ? error.message : '';
    return {
      proof: failed(/network/i.test(text) ? 'network' : 'verification_failed', {
        credId,
        account: account.accountAddress,
      }),
      contextBlock: null,
      nodeReads,
    };
  }
  if (verified.type !== 'success')
    return {
      proof: failed('verification_failed', { credId, account: account.accountAddress }),
      contextBlock: null,
      nodeReads,
    };

  // what the proof covers: the context and the statements as the verifier read them, not as the JSON beside it claims
  const request = verified.result;
  const claim = request.subjectClaims[0];
  const given = request.context.given;
  const labelled = (list: readonly { label: string; context: unknown }[], label: string): unknown =>
    list.find((c) => c.label === label)?.context;
  const nonce = contextText(labelled(given, 'Nonce'));
  const resourceId = contextText(labelled(given, 'ResourceID'));
  // a context that is not a block hash is no block at all: the context check then fails as "not_looked_up"
  const rawContextHash = contextText(labelled([...request.context.requested, ...given], 'BlockHash'));
  const contextBlockHash = rawContextHash !== null && HEX64.test(rawContextHash) ? rawContextHash : null;
  const proof: ProofFacts = {
    verified: true,
    credId,
    account: account.accountAddress,
    status,
    nonce,
    resourceId,
    contextBlockHash,
    statements: claim === undefined ? [] : claim.statement.map((s) => normalizeStatement(s)),
  };

  // the context block, as the node reports it. A hash that is not a block hash is not looked up at all.
  let contextBlock: ContextBlockFacts | null = null;
  if (contextBlockHash !== null) {
    let info: BlockInfo | null = null;
    try {
      info = await reader.blockInfo(contextBlockHash);
    } catch (error) {
      if (!(error instanceof ChainReadError) || error.kind !== 'block_unavailable') throw error;
    }
    nodeReads.push({
      id: 'blockInfo',
      blockHash: contextBlockHash,
      responseSha256: hashOf(
        info === null
          ? null
          : { hash: info.hash, height: info.height, slotTime: info.slotTime, finalized: info.finalized },
      ),
    });
    contextBlock =
      info === null
        ? { hash: contextBlockHash, found: false, finalized: false, slotTime: null }
        : {
            hash: contextBlockHash,
            found: info.hash === contextBlockHash,
            finalized: info.finalized,
            slotTime: info.slotTime,
          };
  }
  return { proof, contextBlock, nodeReads };
}

/**
 * Everything the gate, a replay and `allegedly attest check` do for an attestation, at one pinned block: it hashes the
 * presentation, compares the hash with the anchor, and only if they match reads the chain and verifies the proof. The
 * outcome is the receipt's `decoded.attestation`, with the node reads that were made.
 */
export async function checkAttestation(args: {
  reader: ChainReader;
  /** The presentation as the payment carried it, or null. */
  presentation: unknown | null;
  /** The text at aa/attestation on the agent at the pinned block, or null. */
  anchor: string | null;
  requirement: AttestationRequirement;
  /** The agent token's Base58Check CIS-2 address, which is the presentation's resource id. */
  tokenAddress: string;
  /** The account that owns the selected agent. */
  owner: string;
  block: BlockInfo;
  network: ConcordiumNetworkName;
}): Promise<{ decoded: AttestationDecoded; nodeReads: ReceiptNodeReadV2[] }> {
  const base = {
    requirement: args.requirement,
    presentation: args.presentation,
    anchor: args.anchor,
    expected: {
      nonce: attestationNonce(args.tokenAddress, args.owner),
      resourceId: args.tokenAddress,
      owner: args.owner,
    },
    pinnedSlotTime: args.block.slotTime,
  };
  // the hash decides whether anything is read: a presentation that is not the anchored one costs the chain nothing
  const first = evaluateAttestation({ ...base, proof: null, contextBlock: null });
  if (args.presentation === null || first.checks[0]?.result === 'fail')
    return { decoded: first, nodeReads: [] };
  const facts = await readChainFacts({
    reader: args.reader,
    presentation: args.presentation,
    block: args.block,
    network: args.network,
  });
  return {
    decoded: evaluateAttestation({ ...base, proof: facts.proof, contextBlock: facts.contextBlock }),
    nodeReads: facts.nodeReads,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The owner's side: building a presentation, headless

const YMD_DIGITS = (n: number): string => {
  const d = new Date(n * 86_400_000);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
};

export interface ProvableStatement {
  type: 'AttributeInRange' | 'AttributeInSet';
  attributeTag: string;
  lower?: string;
  upper?: string;
  set?: string[];
}

/**
 * The statements that satisfy a requirement as of `createdYmd`, the date of the context block the presentation will name.
 * minAge: born on or before the cut-off, that is, before the day after it. idNotExpired: the document expires on or after
 * that date. countryIn: the set the requirement allows (the proof can only be made if the identity's country is in it).
 */
export function statementsFor(requirement: AttestationRequirement, createdYmd: string): ProvableStatement[] {
  const out: ProvableStatement[] = [];
  for (const s of requirement.statements as StatementRequirement[]) {
    if (s.type === 'minAge') {
      const cutoff = latestBirthForAge(createdYmd, s.years);
      const day = cutoff === null ? null : dayNumber(cutoff);
      if (day === null) throw new Error('the date or the age is out of range');
      out.push({
        type: 'AttributeInRange',
        attributeTag: 'dob',
        lower: '19000101',
        upper: YMD_DIGITS(day + 1),
      });
    } else if (s.type === 'idNotExpired') {
      out.push({
        type: 'AttributeInRange',
        attributeTag: 'idDocExpiresAt',
        lower: createdYmd,
        upper: '99991231',
      });
    } else {
      out.push({ type: 'AttributeInSet', attributeTag: 'countryOfResidence', set: [...s.countries].sort() });
    }
  }
  return out;
}

export interface BuildPresentationInput {
  /** The wallet's BIP-39 seed phrase (never printed, never stored by this function). */
  seedPhrase: string;
  network: ConcordiumNetworkName;
  /** The identity object file's `attributeList`. */
  attributeList: unknown;
  identityProvider: number;
  identityIndex: number;
  credNumber: number;
  /** The account credential's registration id, 96 lowercase hex characters. */
  credId: string;
  tokenAddress: string;
  ownerAccount: string;
  /** A finalized block's hash, which the proof covers. Its slot time is what freshness is judged on. */
  contextBlockHash: string;
  /**
   * ONLY for a test fixture: a resource id other than the token address, with the nonce still the one for the token address
   * and the owner. A presentation like that is what the resource-id check exists to refuse, and it cannot be made any other
   * way. The product never sets it.
   */
  resourceIdForTests?: string;
  statements: ProvableStatement[];
  globalContext: CryptographicParameters;
}

/**
 * Builds the presentation headlessly: the nonce is SHA-256 of the domain, the agent token's address and the owner's account,
 * the resource id is the token's address, and the context block is the hash given. The proof can only be made for true
 * statements: asking for one the identity does not satisfy throws.
 */
export function buildPresentation(input: BuildPresentationInput): VerifiablePresentationV1.JSON {
  if (!HEX96.test(input.credId))
    throw new Error('the credential registration id is not 96 lowercase hex characters');
  if (!HEX64.test(input.contextBlockHash))
    throw new Error('the context block hash is not 64 lowercase hex characters');
  const wallet = ConcordiumHdWallet.fromSeedPhrase(input.seedPhrase.trim(), input.network);
  const statements = input.statements as never;
  const commitments = createAccountCommitmentInputWithHdWallet(
    statements,
    input.identityProvider,
    input.attributeList as never,
    wallet,
    input.identityIndex,
    input.credNumber,
  );
  const claims = VerifiablePresentationV1.createAccountClaims(
    input.network,
    CredentialRegistrationId.fromHexString(input.credId),
    input.identityProvider,
    statements,
  );
  const context = VerifiablePresentationV1.createContext(
    VerificationRequestV1.createSimpleContext(
      hexToBytes(attestationNonce(input.tokenAddress, input.ownerAccount)),
      ATTESTATION_CONNECTION_ID,
      // always the token address, except for a test fixture that must be wrong on this one field and right on the nonce
      input.resourceIdForTests ?? input.tokenAddress,
      ATTESTATION_CONTEXT_STRING,
    ),
    [{ label: 'BlockHash', context: BlockHash.fromHexString(input.contextBlockHash) }],
  );
  return VerifiablePresentationV1.create(
    { context, subjectClaims: [claims] },
    [commitments],
    input.globalContext,
  ).toJSON();
}
