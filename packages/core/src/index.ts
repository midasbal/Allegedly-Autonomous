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
  AccountKeysRecord,
  EnergyRateRecord,
  TokenInfoRecord,
  CredentialAccountRecord,
  TransactionRecord,
  CryptographicParametersRecord,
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
  CONFIGURED_NETWORK_NAMES,
  DEFAULT_EVM_CHAIN,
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
  readAgentOfWithKey,
  parseExternalKey,
  readAgentOf,
  readAgentWallet,
  parseAgentWallet,
  readOwnerOfKey,
  unwrapOption,
  warmRegistryReads,
  type AgentRecord,
  type AgentRecordExt,
  type ExternalKeyRecord,
  type AgentWalletRecord,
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
  MANDATE_FIELDS,
  MANDATE_KEY,
  MANDATE_POLICIES,
  MANDATE_STATUSES,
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
export {
  ATTESTATION_CONNECTION_ID,
  ATTESTATION_CONTEXT_STRING,
  ATTESTATION_CHECK_DETAILS,
  ATTESTATION_FAILURES,
  ATTESTATION_KEY,
  ATTESTATION_MODES,
  ATTESTATION_NONCE_DOMAIN,
  MAX_ATTESTATION_AGE_SECONDS,
  MAX_PRESENTATION_BYTES,
  anchorText,
  applyAttestation,
  attestationNonce,
  checkStatement,
  dayNumber,
  evaluateAttestation,
  firstFailure,
  formatAnchor,
  fromWireRequirement,
  toWireRequirement,
  latestBirthForAge,
  normalizeStatement,
  parseAnchor,
  parseAttestationRequirement,
  presentationCanonicalBytes,
  presentationRefOf,
  presentationSha256,
  ymdOfUnix,
  type AttestationCheck,
  type AttestationDecoded,
  type AttestationFailure,
  type AttestationInput,
  type AttestationMode,
  type AttestationRequirement,
  type AttestationStatus,
  type CheckResult,
  type ContextBlockFacts,
  type CredentialStatusName,
  type PresentedStatement,
  type ProofFacts,
  type ProofFailure,
  type PresentationLookup,
  type RequirementParse,
  type StatementRequirement,
  type WireAttestationRequirement,
  type WireStatementRequirement,
} from './attestation.js';
export {
  checkAttestationForToken,
  readAttestationAnchor,
  type TokenAttestationCheck,
} from './attestation-check.js';
export {
  buildPresentation,
  checkAttestation,
  looksLikePresentation,
  readChainFacts,
  statementsFor,
  type BuildPresentationInput,
  type ChainFacts,
  type ConcordiumNetworkName,
  type ProvableStatement,
} from './attestation-sdk.js';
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
export { NODE_READ_IDS, REGISTERED_READ_IDS, REPLAYABLE_READ_IDS, VERDICT_REASONS_V2 } from './types-v2.js';
// the closed sets of the verdicts and reports, as values: the arrays the types are derived from
export {
  CHAIN_READ_FAILURE_DETAILS,
  CONTEXT_CLASSIFICATIONS,
  DECISIONS,
  PIN_FIELDS,
  PRECHECK_DETAILS,
  RATE_LIMIT_DETAILS,
  REGISTRY_STATUSES,
  UNSUPPORTED_SIGNATURE_DETAILS,
} from './types.js';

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
  CARD_FETCH_ERRORS,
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
  tokenFromText,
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
  preflightNative,
  type AccountabilityAdvert,
  type AdvertParse,
  type AdvertPayee,
  type AdvertRail,
  type AdvertRailKind,
  type PreflightInput,
  type PreflightNativeInput,
  type PreflightResult,
} from './accountability.js';

export {
  MAX_OWNER_EXPIRY_SECONDS,
  MAX_OWNER_SIGNATURES,
  OWNER_CALLS,
  OWNER_METADATA_KEYS,
  checkOwnerTransaction,
  metadataKeyOf,
  ownerEnergyBound,
  ownerLargestWorstCaseFeeMicroCcd,
  ownerSignableJson,
  ownerWorstCaseFeeMicroCcd,
  parseOwnerTransaction,
  verifyOwnerSenderSignature,
  type OwnerCall,
  type OwnerRefusal,
  type OwnerTransactionRecord,
} from './owner-tx.js';
export { decideNative, type NativeDecisionInput } from './decide-v2.js';
export {
  PAYEE_RAILS,
  PAYEE_REASONS,
  addressOfCompressedKey,
  resolvePayee,
  type PayeeRead,
  type PayeeReason,
  type PayeeResolution,
  type ResolvePayeeInput,
} from './payee.js';
export { TOKEN_INVALID_DETAILS, selectedOwner } from './types-v2.js';

export {
  BASE_COST_ENERGY,
  isConcordiumAccount,
  CCD_ACCOUNT_NAMESPACE,
  CCD_PAYLOAD_KIND,
  MAX_CCD_EXPIRY_SECONDS,
  MAX_EXECUTION_ENERGY,
  tokenInvalidOf,
  worstCaseFeeMicroCcd,
  ccdMandateTerms,
  ccdPaymentVerdict,
  ccdSignableJson,
  evaluateCcdPayment,
  isCcdRequirements,
  parseSignedTransaction,
  tokenClaimOf,
  verifyCcdSenderSignature,
  type CcdEvaluation,
  type CcdSignature,
  type CcdTransactionRecord,
  type ReceiptCcdPaymentV2,
} from './native-ccd.js';

export {
  CHAIN_GENESIS,
  DECIMAL,
  HEX64,
  buildChainEntry,
  chainEntryHash,
  nextSeq,
  verifyHashChain,
  type ChainBreak,
  type ChainBreakReason,
  type ChainVerification,
} from './hash-chain.js';
export {
  ANCHOR_BYTES,
  ANCHOR_TAG,
  REGISTER_DATA_MAX_BYTES,
  RECEIPT_LOG_KINDS,
  anchorBytesOfEventHex,
  buildReceiptLogEntry,
  decodeLogAnchor,
  encodeLogAnchor,
  isReceiptLogEntry,
  parseAnchorRecord,
  parseJsonLines,
  verifyAnchorsOffline,
  verifyAnchorsOnline,
  verifyReceiptLog,
  type AnchorClaim,
  type AnchorProblem,
  type AnchorReason,
  type AnchorRecord,
  type ReceiptLogEntry,
  type ReceiptLogKind,
} from './receipt-log.js';
export {
  AGENT_OUTCOMES,
  buildAgentLogEntry,
  isAgentLogEntry,
  verifyAgentLog,
  type AgentLogEntry,
  type AgentLogFields,
  type AgentOutcome,
  type AgentPayeeCheck,
} from './agent-log.js';
export {
  auditAgentEntries,
  compareReceiptToAgentEntry,
  type AuditDeps,
  type AuditFinding,
  type AuditReport,
  type AuditStatus,
} from './audit.js';
export {
  BUNDLE_SIGNATURE_PREFIX,
  BUNDLE_TYPE,
  BUNDLE_VERSION,
  OFFLINE_SCOPE,
  ONLINE_SCOPE,
  buildBundle,
  bundleShapeProblem,
  manifestMessage,
  parseRelationship,
  receiptMatchesRelationship,
  verifyBundleOffline,
  verifyBundleOnline,
  type Bundle,
  type BundleCheck,
  type BundleManifest,
  type BundlePart,
  type BundleReport,
  type BuildBundleInput,
  type OnlineOptions,
  type Relationship,
  type RelationshipKind,
} from './bundle.js';
export { isPublishable } from './publishable.js';
export { HIDDEN_RANGES, escapeHiddenForJson, isHiddenCodePoint, replaceHidden } from './hidden-text.js';
export {
  ERC8004_IDENTITY_REGISTRIES,
  LINK_NOTICE,
  checkLink,
  type EvmCaller,
  type LinkCheck,
  type LinkErcSide,
  type LinkInput,
  type LinkReport,
  type LinkResult,
} from './link.js';
export { createEvmCaller } from './link-evm.js';
export {
  readKeyStatus,
  type KeyStatus,
  type KeyStatusContext,
  type KeyStatusInput,
  type RegistryModuleStatus,
} from './key-status.js';

export type * from './types.js';
export type * from './types-v2.js';
