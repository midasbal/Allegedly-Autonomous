// The seller-side accountability gate. Framework-agnostic: it registers hooks on an x402 resource server and
// keeps its per-request state in a scope that the web layer opens around each request.

export {
  AccountabilityGate,
  DEFAULT_LIMITS,
  RECEIPT_HEADER,
  isPublishable,
  type GateEvent,
  type GateLimits,
  type GateOptions,
  type HookAbort,
  type HookTarget,
  type PaymentHookContext,
  type SettleResultHookContext,
  type TofuOptions,
} from './gate.js';
export {
  AttestationStoreFull,
  FileAttestationStore,
  MemoryAttestationStore,
  type AttestationStore,
  type AttestationStoreLimits,
  type AttestationStoreStats,
} from './attestations.js';
export {
  accountabilityDeclaration,
  accountabilityExtension,
  type AccountabilityServerExtension,
} from './extension.js';
export { ConcurrencyLimiter, KeyedTokenBuckets, type BucketOptions, type Take } from './limits.js';
export { FilePinBook, type PinBook, type PinRecord } from './pins.js';
export { loadRecorder } from './recorder.js';
export { currentScope, runInScope, type RequestScope } from './scope.js';
export { ChainLogCorruptError, ChainLogFullError, FileChainLog } from './chain-log.js';
export {
  ANCHORS_FILENAME,
  LoggedReceiptStore,
  RECEIPT_LOG_FILENAME,
  openReceiptLog,
  type ReceiptLog,
} from './receipt-log-store.js';
export {
  FileReceiptStore,
  StoreFullError,
  type FileReceiptStoreOptions,
  type ReceiptStore,
  type StoredReceipt,
} from './store.js';
