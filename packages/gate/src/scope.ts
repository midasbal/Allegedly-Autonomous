import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * State that belongs to one HTTP request. The x402 hooks cannot see the HTTP response, so the web layer opens a
 * scope around each request, the gate writes what it decided into it, and the web layer reads it back when it
 * builds the response (for the receipt id header, or to turn a throttle into a 429).
 */
export interface RequestScope {
  /** An identifier for the caller, for per-client throttling. The web layer sets it, for example from the socket address. */
  client?: string;
  /** Set by the web layer when it has already charged this request to the client bucket. */
  clientAdmitted?: boolean;
  /** The id of the latest receipt the gate made for this request. */
  receiptId?: string;
  /** Set when the gate throttled the request, so the web layer can answer 429 with Retry-After. */
  throttle?: { detail: 'client' | 'payer' | 'capacity'; retryAfterSeconds: number };
}

const storage = new AsyncLocalStorage<RequestScope>();

export function runInScope<T>(scope: RequestScope, fn: () => T): T {
  return storage.run(scope, fn);
}

export function currentScope(): RequestScope | undefined {
  return storage.getStore();
}
