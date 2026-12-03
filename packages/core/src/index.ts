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
export type {
  BlockInfo,
  ChainReader,
  DecodeArgs,
  EncodeArgs,
  InvokeArgs,
  ReaderSession,
} from './chain/reader.js';
export {
  DEFAULT_DEADLINE_MS,
  DEFAULT_TESTNET_NODE,
  GrpcWebChainReader,
  type GrpcWebReaderOptions,
} from './chain/grpc-web-reader.js';
export {
  CrossCheckError,
  FailoverChainReader,
  endpointId,
  parseEndpointList,
  type EndpointConfig,
  type FailoverOptions,
} from './chain/failover-reader.js';
export { endpointsFromEnv, readerFromEnv } from './chain/reader-env.js';
export {
  MAINNET_GENESIS_HASH,
  MAINNET_REGISTRY,
  NETWORK_CONFIGS,
  isTrustedModule,
  networkByGenesis,
  parseTrustedModules,
  type ConfiguredNetworkName,
  type NetworkConfig,
  type RegistryRole,
  type TrustedModule,
  type TrustedModules,
} from './networks.js';

export {
  BINDING_KEY_TYPE,
  BINDING_NAMESPACE,
  NETWORKS,
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  expectedParameterJson,
  parseAgentRecord,
  parseAgentRecordExt,
  parseMetadataRecord,
  readMetadata,
  MAX_METADATA_BYTES,
  type MetadataRecord,
  parseKeyRecord,
  readAgentByExternalReference,
  readAgentByExternalReferenceExt,
  readAgentOfExt,
  readAgentOf,
  readOwnerOfKey,
  unwrapOption,
  warmRegistryReads,
  type AgentRecord,
  type AgentRecordExt,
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
  LEGACY_NAMESPACE,
  MAX_ACCEPT_NAMESPACES,
  defaultAcceptNamespaces,
  evmChainId,
  isNamespace,
  namespaceForChain,
  parseAcceptNamespaces,
} from './namespaces.js';
export { decideV2, referenceOwnerV2, type DecisionV2, type NamespaceView } from './decide-v2.js';
export {
  MANDATE_KEY,
  MANDATE_MAX_VALUE_BYTES,
  applyMandate,
  assessMandate,
  buildMandate,
  mandateBreaks,
  parseMandate,
  type MandateDecoded,
  type MandateField,
  type MandateInput,
  type MandateParse,
  type MandatePayment,
  type MandatePolicy,
  type MandateStatus,
  type ParsedMandate,
} from './mandate.js';
export { effectivePolicy, resolveV2, type ResolutionV2, type ResolveInputV2 } from './resolver-v2.js';
export { parsePolicyV2 } from './policy.js';

export {
  RECEIPT_VERSION,
  RECEIPT_VERSION_V2,
  RECORDER_MESSAGE_PREFIX,
  RECORDER_MESSAGE_PREFIX_V2,
  assertAnyReceiptShape,
  assertReceiptShape,
  finalizeReceipt,
  finalizeReceiptV2,
  receiptId,
  recorderFromAccount,
  recorderMessage,
  recoverRecorderPublicKey,
  verifyRecorderSignature,
  withSettlement,
  type FinalizeOptions,
  type Recorder,
} from './receipt.js';

export { validateReceipt, validateReceiptV2 } from './receipt-validate.js';
export { replay, type ReplayCheck, type ReplayOptions, type ReplayReport } from './replay.js';
export { REGISTERED_READ_IDS, REPLAYABLE_READ_IDS } from './types-v2.js';

export {
  AUTHORIZATION_USED_TOPIC,
  confirmAuthorizationUsed,
  createSettlementChecker,
  type AuthorizationRef,
  type EvmTxReceiptLike,
  type SettlementCheckResult,
  type SettlementChecker,
} from './settlement.js';

export {
  BADGE_EXTENSION_URI,
  CARD_LIMITS,
  CARD_NOTICE,
  badgeCaip19,
  badgeShort,
  ccdChainId,
  checkAgentCard,
  contractCaip10,
  decideBadge,
  parseAgentCard,
  parseTokenAddress,
  type BadgeResult,
  type CardBadge,
  type CardEvidence,
  type CardFetchError,
  type CardFetcher,
  type CardFields,
  type CardParse,
  type CardRegistration,
  type CardService,
  type FetchedCard,
} from './card.js';

export {
  ACCOUNTABILITY_EXTENSION_KEY,
  ACCOUNTABILITY_SPEC_VERSION,
  ADVERT_SCHEMA,
  advertAsExtension,
  buildAdvert,
  parseAdvert,
  preflight,
  type AccountabilityAdvert,
  type AdvertParse,
  type PreflightInput,
  type PreflightResult,
} from './accountability.js';

export type * from './types.js';
export type * from './types-v2.js';
