// Namespaces under which an EVM key can be bound in the CIS-8 key registry.
//
// CIS-8 names a namespace with a CAIP-style chain identifier, and for an EVM key that is `eip155:<chainId>`. Bindings made
// before the namespace fix used the bare `eip155`. That form is still read (it is how the demo payer key was bound) but
// new bindings do not use it.

/**
 * The pseudo-namespace of a native Concordium payment: the payer is an account, so no key is bound under any namespace. It
 * stands where a namespace stands in a receipt (accepted, matched, selected) and is never a namespace a policy can accept.
 */
export const CCD_ACCOUNT_NAMESPACE = 'ccd-account' as const;

/** The bare namespace of the first bindings. Read-only legacy: new bindings use `eip155:<chainId>`. */
export const LEGACY_NAMESPACE = 'eip155' as const;

const CAIP2_EVM = /^eip155:(0|[1-9][0-9]{0,19})$/;

/** The most namespaces one policy may accept. Each costs two registry reads per payment. */
export const MAX_ACCEPT_NAMESPACES = 6;

/** Whether a string is a namespace this software reads: the legacy bare `eip155`, or `eip155:<digits>`. */
export function isNamespace(value: string): boolean {
  return value === LEGACY_NAMESPACE || CAIP2_EVM.test(value);
}

/** The chain id of an `eip155:<chainId>` namespace or network, or null for the bare namespace and anything else. */
export function evmChainId(value: string): string | null {
  const match = CAIP2_EVM.exec(value);
  return match === null ? null : (match[1] ?? null);
}

/** The namespace a new binding uses for payments on a chain: eip155:<chainId>. */
export function namespaceForChain(chainId: string): string {
  if (!/^(0|[1-9][0-9]{0,19})$/.test(chainId)) throw new Error('a chain id is a decimal number');
  return `eip155:${chainId}`;
}

/**
 * The default accepted namespaces for a payment on `paymentNetwork`, most specific first: the exact chain, then the
 * legacy bare form. A network that is not an EVM chain accepts only the legacy form.
 */
export function defaultAcceptNamespaces(paymentNetwork: string): string[] {
  return CAIP2_EVM.test(paymentNetwork) ? [paymentNetwork, LEGACY_NAMESPACE] : [LEGACY_NAMESPACE];
}

/** Validates an ordered list of accepted namespaces. Throws with a readable message. The order is most specific first. */
export function parseAcceptNamespaces(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ACCEPT_NAMESPACES)
    throw new Error(`acceptNamespaces must be an array of 1 to ${MAX_ACCEPT_NAMESPACES} namespaces`);
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !isNamespace(entry))
      throw new Error('acceptNamespaces holds eip155 or eip155:<chainId> entries only');
    if (out.includes(entry)) throw new Error('acceptNamespaces must not repeat a namespace');
    out.push(entry);
  }
  return out;
}
