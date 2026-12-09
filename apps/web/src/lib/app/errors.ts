/** An error the app can explain: `reason` is a code in refusals.ts, `detail` is a short fact (never a secret). */
export class AppError extends Error {
  constructor(
    readonly reason: string,
    readonly detail?: string,
    readonly status?: number,
  ) {
    super(reason);
    this.name = 'AppError';
  }
}

const REJECTED = /reject|declin|denied|cancel|refus|user closed/i;

/** Whether a wallet error means the visitor said no (EIP-1193 code 4001, or the wording the Concordium wallet uses). */
export function isUserRejection(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (code === 4001 || code === 'ACTION_REJECTED') return true;
  }
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return REJECTED.test(text);
}

/** The EIP-1193 error code of a thrown value, if it has one. */
export const codeOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;

/** Turns anything thrown into an AppError, keeping a short fact and never the whole object. */
export function toAppError(error: unknown, fallback: string): AppError {
  if (error instanceof AppError) return error;
  if (isUserRejection(error)) return new AppError('user_rejected');
  // EIP-1193 4100: "The requested account and/or method has not been authorized by the user". MetaMask grants a site access per
  // account and per network, so this is a permission to put right in MetaMask, never a fault of the request or its signature.
  if (codeOf(error) === 4100)
    return new AppError(
      'metamask_unauthorized',
      error instanceof Error ? error.message.slice(0, 200) : undefined,
    );
  // a failed read of the chain (a node that did not answer, a rate limit, the wrong network) is the node's, not a fault of the page
  if (error instanceof Error && error.name === 'ChainReadError')
    return new AppError('node_unreachable', error.message.slice(0, 200));
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return new AppError(fallback, text.slice(0, 200) || undefined);
}
