// Public API of @allegedly-autonomous/core. Everything exported here is safe in Node and in browsers.

export { bytesToHex, hexToBytes } from './bytes.js';
export { canonicalBytes, canonicalHash, canonicalJson, sha256Hex } from './canonical-json.js';

export {
  ERC6492_MAGIC,
  compressPublicKey,
  evaluatePayment,
  parseRequirements,
  normalizeSignature,
  recoverSigner,
  transferAuthorizationDigest,
  type EvaluateOptions,
  type PaymentEvaluation,
} from './payment.js';

export { DEFAULT_POLICY, parsePolicy, policyHash } from './policy.js';

export {
  CallPacer,
  ChainReadError,
  classifyChainError,
  isRateLimited,
  type PacerOptions,
} from './chain/pacer.js';
export type { BlockInfo, ChainReader, DecodeArgs, EncodeArgs, InvokeArgs } from './chain/reader.js';
export {
  DEFAULT_TESTNET_NODE,
  GrpcWebChainReader,
  type GrpcWebReaderOptions,
} from './chain/grpc-web-reader.js';

export {
  BINDING_KEY_TYPE,
  BINDING_NAMESPACE,
  NETWORKS,
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  expectedParameterJson,
  parseAgentRecord,
  parseKeyRecord,
  readAgentByExternalReference,
  readAgentOf,
  readOwnerOfKey,
  unwrapOption,
  warmRegistryReads,
  type AgentRecord,
  type KeyRecord,
  type NetworkName,
  type ReadResult,
} from './registry.js';

export {
  classifyContext,
  decide,
  resolve,
  type Admission,
  type Decision,
  type ResolveInput,
  type Resolution,
} from './resolver.js';

export {
  RECEIPT_VERSION,
  RECORDER_MESSAGE_PREFIX,
  assertReceiptShape,
  finalizeReceipt,
  receiptId,
  recorderFromAccount,
  recorderMessage,
  recoverRecorderPublicKey,
  verifyRecorderSignature,
  withSettlement,
  type FinalizeOptions,
  type Recorder,
} from './receipt.js';

export { validateReceipt } from './receipt-validate.js';
export { replay, type ReplayCheck, type ReplayOptions, type ReplayReport } from './replay.js';

export {
  AUTHORIZATION_USED_TOPIC,
  confirmAuthorizationUsed,
  createSettlementChecker,
  type AuthorizationRef,
  type EvmTxReceiptLike,
  type SettlementCheckResult,
  type SettlementChecker,
} from './settlement.js';

export type * from './types.js';
