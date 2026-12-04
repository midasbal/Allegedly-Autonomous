// Public types shared across the core package. Receipt v1 field names mirror spec/receipt-v1.schema.json.
import type { AttestationRequirement } from './attestation.js';

export type Hex = `0x${string}`;

/** A Concordium contract address. Indexes are decimal strings because receipts never carry JSON numbers. */
export interface ContractId {
  index: string;
  subindex: string;
}

/** The registry contracts to read. The defaults in registry.ts point at the Concordium testnet deployment. */
export interface RegistryAddresses {
  keyRegistry: ContractId;
  agentRegistry: ContractId;
}

// ---------------------------------------------------------------------------------------------
// x402 inputs

/** The seller's payment requirements as used by the x402 exact scheme. */
export interface X402Requirements {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: {
    name?: string;
    version?: string;
    assetTransferMethod?: string;
    [key: string]: unknown;
  };
}

/** The EIP-3009 authorization carried by an x402 exact payment. Values are decimal strings or hex strings. */
export interface Eip3009Authorization {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
}

// ---------------------------------------------------------------------------------------------
// Policy

export const PIN_FIELDS = ['owner', 'token'] as const;
export type PinField = (typeof PIN_FIELDS)[number];

export interface Pin {
  /** A Concordium account address (base58). */
  expectedOwner?: string;
  /** An agent token id as 16 lowercase hex characters (8 little-endian bytes). */
  expectedToken?: string;
  /**
   * Receipt v2 only. The EVM address of the previous signer whose relationship with this agent token a new signer
   * continues. Set by the gate when a signer with no pin of its own is accepted on a token that an earlier signer was
   * pinned to, with the same owner. A pin that carries it passes as "continued". Receipt v1 never carries it.
   */
  continuedFrom?: string;
}

export interface Policy {
  id: string;
  version: string;
  /** CAIP-2 identifiers of the payment networks the seller accepts, for example eip155:84532. */
  allowedNetworks: string[];
  pin?: Pin;
  /**
   * Receipt v2 only: the namespaces under which an EVM key may be bound, most specific first. Absent means the default
   * for the payment's chain (see namespaces.ts). Receipt v1 never carries it and its validator rejects it.
   */
  acceptNamespaces?: string[];
  /**
   * Receipt v2 only: what to do when a registry runs a module that is not in the trusted set. "refuse" (the default)
   * refuses with module_untrusted. "record" accepts and flags the module in the receipt. Receipt v1 never carries it.
   */
  modules?: 'refuse' | 'record';
  /**
   * Receipt v2 only: the owner mandate. "off" (the default) reads nothing. "enforce" reads the agent's aa/mandate entry
   * and refuses a payment that breaks it, or whose entry is malformed or expired. "require" also refuses an agent that has
   * no mandate, or one that names another owner. Receipt v1 never carries it.
   */
  mandate?: 'off' | 'enforce' | 'require';
  /**
   * Receipt v2 only: the owner attribute attestation. Absent means "off": nothing is read and nothing is recorded. "record"
   * checks a presentation the payment carries and writes the outcome in the receipt, and accepts the payment whatever the
   * outcome. "require" refuses a payment with no attestation (attestation_required) and one whose attestation fails any check
   * (attestation_invalid). It is written only when it is not "off", and always with `attestationRequirement`.
   */
  attestation?: 'record' | 'require';
  /** What an attestation must show. Present exactly when `attestation` is. */
  attestationRequirement?: AttestationRequirement;
}

// ---------------------------------------------------------------------------------------------
// Verdicts

// The closed sets below are values first and types second: the array is the single source, the type is derived from it, and the MCP
// server's allow-lists import the arrays (so a code added here cannot be missing there).

/** The details of a `precheck_failed` refusal. The last five are those of the native Concordium rail. */
export const PRECHECK_DETAILS = [
  'malformed_payload',
  'scheme_unsupported',
  'network_not_allowed',
  'network_mismatch',
  'asset_mismatch',
  'pay_to_mismatch',
  'amount_mismatch',
  'not_yet_valid',
  'expired',
  'nonce_shape',
  'address_shape',
  'missing_eip712_domain',
  'expiry_too_far',
  'sponsor_not_fee_payer',
  'sender_is_sponsor',
  'unsupported_transaction',
  'energy_too_high',
] as const;
export type PrecheckDetail = (typeof PRECHECK_DETAILS)[number];

export const UNSUPPORTED_SIGNATURE_DETAILS = ['permit2', 'erc6492', 'non_ecdsa_length'] as const;
export type UnsupportedSignatureDetail = (typeof UNSUPPORTED_SIGNATURE_DETAILS)[number];

export const CHAIN_READ_FAILURE_DETAILS = [
  'rate_limited',
  'network',
  'block_unavailable',
  'schema_unavailable',
  'invoke_failed',
  'unexpected_shape',
] as const;
export type ChainReadFailureDetail = (typeof CHAIN_READ_FAILURE_DETAILS)[number];

/** Why a seller throttled a request before reading the chain. It is an operator decision, not a finding. */
export const RATE_LIMIT_DETAILS = ['client', 'payer', 'capacity'] as const;
export type RateLimitDetail = (typeof RATE_LIMIT_DETAILS)[number];

export interface PinMismatchDetail {
  field: PinField;
  expected: string;
  got: string;
}

export type Verdict =
  | { decision: 'accept'; reason: 'accountable' }
  | { decision: 'refuse'; reason: 'precheck_failed'; detail: PrecheckDetail }
  | { decision: 'refuse'; reason: 'unsupported_signature'; detail: UnsupportedSignatureDetail }
  | {
      decision: 'refuse';
      reason:
        | 'signature_mismatch'
        | 'key_not_bound'
        | 'key_revoked'
        | 'key_bound_no_active_agent'
        | 'owner_mismatch';
    }
  | { decision: 'refuse'; reason: 'pin_mismatch'; detail: PinMismatchDetail }
  | { decision: 'refuse'; reason: 'chain_read_failed'; detail: ChainReadFailureDetail }
  | { decision: 'refuse'; reason: 'rate_limited'; detail: RateLimitDetail };

export type VerdictReason = Verdict['reason'];

export type PinResult = { result: 'none' } | { result: 'pass' } | ({ result: 'fail' } & PinMismatchDetail);

export const CONTEXT_CLASSIFICATIONS = ['revoked', 'transferred', 'unlinked', 'unknown'] as const;
export type ContextClassification = (typeof CONTEXT_CLASSIFICATIONS)[number];

/** The decisions of a verdict. */
export const DECISIONS = ['accept', 'refuse'] as const;

/** The status of a key or an agent in a registry. */
export const REGISTRY_STATUSES = ['Active', 'Revoked'] as const;

// ---------------------------------------------------------------------------------------------
// Receipt v1

export type PayloadKind = 'eip3009' | 'permit2' | 'malformed';

export interface ReceiptRead {
  id: 'ownerOfKey' | 'agentByExternalReference' | 'agentOf';
  contract: ContractId;
  contractName: 'CIS-8' | 'CIS-8004';
  entrypoint: string;
  moduleRef: string;
  parameterHex: string;
  returnHex: string;
}

export interface ReceiptPayment {
  requirements: {
    scheme: string;
    network: string;
    asset: string;
    amount: string;
    payTo: string;
    assetTransferMethod: string;
    domain: { name: string; version: string } | null;
  };
  payloadKind: PayloadKind;
  /** The terms the payment says it accepted (its `accepted` echo), or null when the payload carried none. */
  accepted: {
    network: string | null;
    asset: string | null;
    payTo: string | null;
    amount: string | null;
  } | null;
  authorization: Eip3009Authorization | null;
  signature: string | null;
  eip712: { chainId: string; digest: Hex } | null;
}

export interface ReceiptChain {
  /** CAIP-2 identifier derived from the genesis hash: ccd:<first 32 hex characters>. */
  network: string;
  genesisHash: string;
  block: { hash: string; height: string; slotTime: string };
  keyRegistry: ContractId;
  agentRegistry: ContractId;
}

export interface ReceiptDecoded {
  keyOwner: string | null;
  keyStatus: 'Active' | 'Revoked' | null;
  agentOwner: string | null;
  agentStatus: 'Active' | 'Revoked' | null;
  tokenId: string | null;
  agentWallet: string | null;
}

export interface ReceiptContext {
  token: string;
  classification: ContextClassification;
}

/**
 * Present only on a receipt made when a seller re-checked a verified payment just before settling it.
 * `reused` means the finalized block had not moved since the verify step, so the verify result was carried
 * over. `reread` means the registries were read again at a newer finalized block.
 */
export interface ReceiptSettleCheck {
  mode: 'reused' | 'reread';
  /** The id of the receipt made at the verify step. */
  verifyReceiptId: string;
}

export interface ReceiptBody {
  type: 'allegedly-autonomous/receipt';
  kind: 'resolution';
  notice: 'Resolution receipt. Not proof of payment.';
  /** The counterparty clock when the payment was examined. Non-authoritative; used to replay the validity-window check. */
  observedAtUnix: string;
  payment: ReceiptPayment;
  recovered: { publicKey: string; address: string } | null;
  chain: ReceiptChain | null;
  binding: { namespace: 'eip155'; keyType: 'secp256k1-compressed' };
  reads: ReceiptRead[];
  decoded: ReceiptDecoded | null;
  policy: Policy;
  policyHash: string;
  pin: PinResult;
  verdict: Verdict;
  context?: ReceiptContext;
  settle?: ReceiptSettleCheck;
  recorder?: { address: string };
}

export interface Settlement {
  network: string;
  /** An EVM transaction hash with its 0x prefix, or for a Concordium network the 64 lowercase hex characters of the hash. */
  transactionHash: string;
}

export interface Receipt {
  v: '1';
  id: string;
  body: ReceiptBody;
  recorderSignature?: Hex;
  settlement?: Settlement;
}
