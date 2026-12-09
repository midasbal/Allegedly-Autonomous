// Receipt v2 types. Field names mirror spec/receipt-v2.schema.json. Receipts v1 and v2 are both frozen (v1 is in types.ts).
import type { AttestationDecoded, AttestationFailure, WireAttestationRequirement } from './attestation.js';
import type { MandateDecoded, MandateField, MandatePolicy } from './mandate.js';
import type { ReceiptCcdPaymentV2 } from './native-ccd.js';
import type {
  ContextClassification,
  ContractId,
  Hex,
  PinResult,
  Policy,
  Receipt,
  ReceiptChain,
  ReceiptContext,
  ReceiptPayment,
  ReceiptSettleCheck,
  Settlement,
  Verdict,
} from './types.js';

/**
 * The registered ids of contract reads. getMetadata (the mandate and the attestation anchor) and getAgentWallet (a native payment's
 * wallet) are read, recorded and replayed. Only operatorOf is registered without being replayed yet: a receipt may carry it, and
 * a replay skips it.
 */
export const REGISTERED_READ_IDS = [
  'ownerOfKey',
  'agentByExternalReference',
  'agentOf',
  'getMetadata',
  'getAgentWallet',
  'operatorOf',
] as const;
export type RegisteredReadId = (typeof REGISTERED_READ_IDS)[number];

/** The read ids this software knows how to replay. A registered id that is not in this list (operatorOf) is accepted in a receipt but skipped. */
export const REPLAYABLE_READ_IDS = [
  'ownerOfKey',
  'agentByExternalReference',
  'agentOf',
  'getMetadata',
  'getAgentWallet',
] as const;

/** One contract read. Reads of ownerOfKey and agentByExternalReference say which namespace they asked about. */
export interface ReceiptReadV2 {
  kind: 'contract';
  /** A registered id, or any other identifier from a later version, which a replay reports as skipped. */
  id: string;
  contract: ContractId;
  contractName: 'CIS-8' | 'CIS-8004';
  entrypoint: string;
  moduleRef: string;
  parameterHex: string;
  returnHex: string;
  namespace?: string;
  /**
   * For a getMetadata read: the metadata key that was read. Absent means the owner mandate's key (aa/mandate), which is what
   * every getMetadata read recorded before attestations was. A read of the attestation anchor names aa/attestation.
   */
  key?: string;
}

/** The node reads an owner attestation is judged on. They are not contract reads, so they are recorded apart from `reads`. */
export const NODE_READ_IDS = [
  'accountByCredId',
  'cryptographicParameters',
  'blockInfo',
  'accountKeys',
  'tokenInfo',
] as const;
export type NodeReadId = (typeof NODE_READ_IDS)[number];

/**
 * One read of the node that is not a contract call: the credential an attestation names (accountByCredId), the global
 * context its proof is verified against (cryptographicParameters), and the context block it names (blockInfo). The response
 * itself is not in the receipt: its hash is, and a replay makes the same read and compares. For the first two, the block is
 * the pinned block; for blockInfo it is the context block. A read that found nothing records the hash of null.
 */
export interface ReceiptNodeReadV2 {
  id: NodeReadId;
  /** The block the read was made at. */
  blockHash: string;
  /** Only for accountByCredId: the credential registration id. */
  credId?: string;
  /** Only for accountKeys: the account whose keys were read, which is the payment's sender. */
  account?: string;
  /** Only for tokenInfo: the protocol-level token whose decimals were read (a native payment of that token). */
  tokenId?: string;
  /** SHA-256 of the RFC 8785 canonical form of the response, or of null when the node had none. */
  responseSha256: string;
}

/** The payment kinds: an x402 EVM exact payment, and a native Concordium sponsored exact payment. */
export type PaymentKindV2 = 'evm-exact-eip3009' | 'ccd-exact-sponsored-v1';

export interface ReceiptEvmPaymentV2 extends Omit<ReceiptPayment, 'payloadKind'> {
  payloadKind: 'evm-exact-eip3009';
  /** What the payload turned out to be: an EIP-3009 authorization, a Permit2 payload, or malformed. */
  payloadForm: ReceiptPayment['payloadKind'];
}

/** A payment as a receipt records it: told apart by `payloadKind`. */
export type ReceiptPaymentV2 = ReceiptEvmPaymentV2 | ReceiptCcdPaymentV2;

export type PayerV2 =
  | { kind: 'evm-key'; publicKey: string; address: string }
  /** A Concordium account, identified by its signature on the transaction, which was verified against the account's keys. */
  | { kind: 'ccd-account'; address: string; signature: 'verified' };

export interface PolicyV2 extends Omit<Policy, 'attestationRequirement'> {
  /** What an attestation must show, as a receipt writes it: its two numbers are decimal strings. Present with `attestation`. */
  attestationRequirement?: WireAttestationRequirement;
  /** The namespaces accepted for this payment, most specific first. The effective list, never a default marker. */
  acceptNamespaces: string[];
  /**
   * The effective module policy. A receipt made by this version always writes it. It is absent only in a receipt made
   * before module pinning existed, which had no module check at all.
   */
  modules?: 'refuse' | 'record';
  /**
   * The effective owner mandate policy. A receipt made by this version always writes it. It is absent only in a receipt
   * made before the mandate existed, which read no mandate.
   */
  mandate?: MandatePolicy;
}

/** What a receipt records about the pin: the pin of receipt v1, and "continued", which only v2 has. */
export type PinResultV2 = PinResult | { result: 'continued'; previousSigner: string };

export type NodeTransport = 'tls' | 'plaintext';
export type NodeRole = 'primary' | 'failover' | 'crosscheck';

/**
 * One node that took part in a resolution. Informational: it says where the reads came from, and a replay does not use
 * it for the verdict. It is inside the hashed body, so it cannot be changed without changing the receipt id.
 */
export interface ReceiptNode {
  /** host:port, without a scheme. */
  endpoint: string;
  transport: NodeTransport;
  role: NodeRole;
  /** Only for the crosscheck role: whether this node reported the same block hash as the pinned one. */
  agreed?: boolean;
}

/** A module reference that is not in the trusted set of its registry. */
export interface UntrustedModule {
  registry: 'keyRegistry' | 'agentRegistry';
  moduleRef: string;
}

export interface ReceiptChainV2 extends ReceiptChain {
  /** The nodes that served this resolution. Absent when the reader did not report them. */
  nodes?: ReceiptNode[];
  /** With policy.modules "record": the modules that were accepted although they are not in the trusted set. */
  untrustedModules?: UntrustedModule[];
}

/** The detail of a chain_read_failed refusal caused by a cross-check, naming both nodes. */
export interface CrossCheckDetail {
  kind: 'crosscheck_disagreement';
  /** The node that pinned the block, then the node that was asked to confirm it. */
  endpoints: [string, string];
  /** The block hash that was pinned. */
  pinned: string;
  /** What the second node reported for that hash: another hash, or null when it did not know the block or not as finalized. */
  reported: string | null;
}

/** One key record, as named in a binding conflict. */
export interface ConflictRecord {
  namespace: string;
  owner: string;
  status: 'Active' | 'Revoked';
}

export interface BindingConflictDetail {
  /** Every accepted namespace that holds a key record, in policy order. */
  records: ConflictRecord[];
}

export type VerdictV2 =
  | Verdict
  | { decision: 'refuse'; reason: 'binding_conflict'; detail: BindingConflictDetail }
  | { decision: 'refuse'; reason: 'module_untrusted'; detail: UntrustedModule }
  | { decision: 'refuse'; reason: 'chain_read_failed'; detail: CrossCheckDetail }
  | { decision: 'refuse'; reason: 'mandate_violation'; detail: { field: MandateField } }
  | { decision: 'refuse'; reason: 'mandate_required' }
  | { decision: 'refuse'; reason: 'attestation_required' }
  | { decision: 'refuse'; reason: 'attestation_invalid'; detail: AttestationFailure }
  /** A native payment that names no agent token: the payer cannot be tied to an agent. */
  | { decision: 'refuse'; reason: 'token_claim_missing' }
  /** A native payment whose sender is not the wallet the claimed agent registered. */
  | { decision: 'refuse'; reason: 'wallet_mismatch' }
  /**
   * A native payment of a protocol-level token that the chain at the pinned block does not support as written: the token is
   * unknown there, or the transfer was written with other decimals than the token has. It is a refusal of its own because it can
   * only be known from a chain read, so it cannot be a precheck (prechecks reproduce without the chain).
   */
  | { decision: 'refuse'; reason: 'token_invalid'; detail: TokenInvalidDetail };

/**
 * Every reason a v2 verdict can carry. It is a value, and the line below it makes the compiler fail if a reason is added to (or removed
 * from) the VerdictV2 union without being added to (or removed from) this list: the list and the union cannot drift.
 */
export const VERDICT_REASONS_V2 = [
  'accountable',
  'precheck_failed',
  'unsupported_signature',
  'signature_mismatch',
  'key_not_bound',
  'key_revoked',
  'key_bound_no_active_agent',
  'owner_mismatch',
  'pin_mismatch',
  'chain_read_failed',
  'rate_limited',
  'binding_conflict',
  'module_untrusted',
  'mandate_violation',
  'mandate_required',
  'attestation_required',
  'attestation_invalid',
  'token_claim_missing',
  'wallet_mismatch',
  'token_invalid',
] as const;
export const VERDICT_REASONS_ARE_EXHAUSTIVE: [
  Exclude<VerdictV2['reason'], (typeof VERDICT_REASONS_V2)[number]>,
  Exclude<(typeof VERDICT_REASONS_V2)[number], VerdictV2['reason']>,
] extends [never, never]
  ? true
  : never = true;

export type TokenInvalidDetail = 'decimals_mismatch' | 'unknown_token';
export const TOKEN_INVALID_DETAILS: readonly TokenInvalidDetail[] = ['decimals_mismatch', 'unknown_token'];

export interface DecodedMatch {
  namespace: string;
  /**
   * What the key registry says about the key. Null for a native payment, which binds no key: nothing was read here, so nothing
   * is recorded here (see `via`).
   */
  keyOwner: string | null;
  keyStatus: 'Active' | 'Revoked' | null;
  agentOwner: string | null;
  agentStatus: 'Active' | 'Revoked' | null;
  tokenId: string | null;
  /**
   * Present only on the match of a native payment: the payer is tied to the agent by its registered wallet (`getAgentWallet`),
   * not by a key. The key fields of such a match are null.
   */
  via?: 'agent-wallet';
}

/** What a decision rests on: for an EVM payment the owner of the key; for a native one the owner of the agent, as `agentOf` says. */
export interface EvmSelectedMatch {
  namespace: string;
  keyOwner: string;
  tokenId: string;
  owner?: undefined;
}
export interface NativeSelectedMatch {
  namespace: string;
  owner: string;
  tokenId: string;
  /** A native match has no key, so no key owner. */
  keyOwner?: undefined;
}
export type SelectedMatch = EvmSelectedMatch | NativeSelectedMatch;

/** The owner a selected match is accountable to. */
export const selectedOwner = (selected: SelectedMatch): string =>
  selected.owner !== undefined ? selected.owner : (selected.keyOwner as string);

export interface DecodedV2 {
  /** One entry per accepted namespace, in policy order. */
  matches: DecodedMatch[];
  /** The namespace, key owner and token the decision rests on, or null when nothing was selected. */
  selected: SelectedMatch | null;
  /** From the selected agent. */
  agentUri: string | null;
  /** Lowercase hex of the 32-byte card hash on chain, from the selected agent. */
  metadataHash: string | null;
  agentWallet: string | null;
  /** Whether the selected agent's wallet is its owner's own account (a weak attribution), or null with no wallet. */
  agentWalletIsOwner: boolean | null;
  /** The owner mandate of the selected agent at the pinned block. Present only when policy.mandate is not "off". */
  mandate?: MandateDecoded;
  /** The owner attestation at the pinned block. Present only when policy.attestation is set. */
  attestation?: AttestationDecoded;
}

export interface BindingV2 {
  /** `ccd-account` for a native payment: no key is bound, the account's own signature is what identifies the payer. */
  keyType: 'secp256k1-compressed' | 'ccd-account';
  /** The accepted namespaces, in policy order. */
  accepted: string[];
  /** The namespace that was selected, or null. */
  matched: string | null;
}

export interface ReceiptBodyV2 {
  type: 'allegedly-autonomous/receipt';
  kind: 'resolution';
  notice: 'Resolution receipt. Not proof of payment.';
  observedAtUnix: string;
  payment: ReceiptPaymentV2;
  payer: PayerV2 | null;
  chain: ReceiptChainV2 | null;
  binding: BindingV2;
  reads: ReceiptReadV2[];
  /** The node reads of an attestation check, in the order they were made. Absent unless one was made. */
  nodeReads?: ReceiptNodeReadV2[];
  decoded: DecodedV2 | null;
  policy: PolicyV2;
  policyHash: string;
  pin: PinResultV2;
  verdict: VerdictV2;
  context?: ReceiptContext;
  settle?: ReceiptSettleCheck;
  /**
   * The recorder's key (secp256k1). `namespaces` names the EVM namespaces the recorder says its key is bound under in the key
   * registry; a replay resolves the recorder in exactly those. It is a claim that the chain confirms or does not: it is
   * independent of the rail of the payment, whose own namespaces (`binding.accepted`) can be `ccd-account`, where a
   * secp256k1 key is never bound.
   */
  recorder?: { address: string; namespaces?: string[] };
}

export interface ReceiptV2 {
  v: '2';
  id: string;
  body: ReceiptBodyV2;
  recorderSignature?: Hex;
  settlement?: Settlement;
  /**
   * Data a replay needs that is not part of the signed body. Today: the presentation an attestation check was run on. The
   * body holds its SHA-256 (decoded.attestation.presentationSha256), so a replay refuses an attachment that does not hash to
   * it, and a receipt shared without the attachment still verifies and replays everything but the attestation.
   */
  attachments?: { attestationPresentation?: unknown };
}

/** A receipt of any version this software reads. */
export type AnyReceipt = Receipt | ReceiptV2;

export type { ContextClassification };
