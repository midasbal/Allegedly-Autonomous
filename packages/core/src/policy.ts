import { fromWireRequirement, parseAttestationRequirement } from './attestation.js';
import { canonicalHash } from './canonical-json.js';
import { CCD_ACCOUNT_NAMESPACE, parseAcceptNamespaces } from './namespaces.js';
import type { Policy } from './types.js';

const CAIP2 = /^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,64}$/;
const CCD_ACCOUNT = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
const TOKEN_ID = /^[0-9a-f]{16}$/;
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/;
const MAX_TEXT = 256;
const MAX_NETWORKS = 64;

/** The default policy: accept Base Sepolia payments, no relationship pin. */
export const DEFAULT_POLICY: Policy = {
  id: 'default',
  version: '1',
  allowedNetworks: ['eip155:84532'],
};

/** Validates an untrusted value and returns a normalized Policy. Throws with a readable message. */
export function parsePolicy(input: unknown): Policy {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    throw new Error('policy must be an object');
  const p = input as Record<string, unknown>;
  const allowed = new Set(['id', 'version', 'allowedNetworks', 'pin']);
  for (const key of Object.keys(p))
    if (!allowed.has(key)) throw new Error(`policy has unknown property ${key}`);
  if (typeof p['id'] !== 'string' || p['id'].length === 0 || p['id'].length > MAX_TEXT)
    throw new Error(`policy.id must be a non-empty string of at most ${MAX_TEXT} characters`);
  if (typeof p['version'] !== 'string' || p['version'].length === 0 || p['version'].length > MAX_TEXT)
    throw new Error(`policy.version must be a non-empty string of at most ${MAX_TEXT} characters`);
  const networks = p['allowedNetworks'];
  if (!Array.isArray(networks) || networks.length === 0 || networks.length > MAX_NETWORKS)
    throw new Error(`policy.allowedNetworks must be an array of 1 to ${MAX_NETWORKS} networks`);
  for (const n of networks)
    if (typeof n !== 'string' || !CAIP2.test(n)) throw new Error(`invalid network identifier ${String(n)}`);

  const policy: Policy = { id: p['id'], version: p['version'], allowedNetworks: [...(networks as string[])] };
  const pin = p['pin'];
  if (pin !== undefined) {
    if (typeof pin !== 'object' || pin === null || Array.isArray(pin))
      throw new Error('policy.pin must be an object');
    const pinRecord = pin as Record<string, unknown>;
    for (const key of Object.keys(pinRecord)) {
      if (key !== 'expectedOwner' && key !== 'expectedToken')
        throw new Error(`policy.pin has unknown property ${key}`);
    }
    const out: NonNullable<Policy['pin']> = {};
    if (pinRecord['expectedOwner'] !== undefined) {
      if (typeof pinRecord['expectedOwner'] !== 'string' || !CCD_ACCOUNT.test(pinRecord['expectedOwner'])) {
        throw new Error('policy.pin.expectedOwner must be a Concordium account address');
      }
      out.expectedOwner = pinRecord['expectedOwner'];
    }
    if (pinRecord['expectedToken'] !== undefined) {
      if (typeof pinRecord['expectedToken'] !== 'string' || !TOKEN_ID.test(pinRecord['expectedToken'])) {
        throw new Error('policy.pin.expectedToken must be 16 lowercase hex characters');
      }
      out.expectedToken = pinRecord['expectedToken'];
    }
    if (Object.keys(out).length === 0) throw new Error('policy.pin must set expectedOwner or expectedToken');
    policy.pin = out;
  }
  return policy;
}

/**
 * Validates a policy that may carry `acceptNamespaces` (receipt v2 and the gate). With `requireAcceptNamespaces`, the
 * list must be present, as in a v2 receipt, where the effective list is always written out. Throws with a readable
 * message. parsePolicy itself still rejects the property, which keeps the v1 receipt validator exact.
 */
export function parsePolicyV2(input: unknown, options: { requireAcceptNamespaces?: boolean } = {}): Policy {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    throw new Error('policy must be an object');
  const { acceptNamespaces, modules, mandate, attestation, attestationRequirement, ...rest } =
    input as Record<string, unknown>;
  // pin.continuedFrom belongs to receipt v2: take it out, let the strict v1 parser check the rest, and put it back checked
  let continuedFrom: string | undefined;
  const pinInput = rest['pin'];
  if (
    typeof pinInput === 'object' &&
    pinInput !== null &&
    !Array.isArray(pinInput) &&
    'continuedFrom' in pinInput
  ) {
    const { continuedFrom: raw, ...pinRest } = pinInput as Record<string, unknown>;
    if (typeof raw !== 'string' || !EVM_ADDRESS.test(raw))
      throw new Error('policy.pin.continuedFrom must be a lowercase EVM address');
    if (pinRest['expectedOwner'] === undefined)
      throw new Error(
        'policy.pin.continuedFrom needs policy.pin.expectedOwner: a continuation names its owner',
      );
    continuedFrom = raw;
    rest['pin'] = pinRest;
  }
  const policy = parsePolicy(rest);
  if (continuedFrom !== undefined && policy.pin !== undefined) policy.pin.continuedFrom = continuedFrom;
  if (
    options.requireAcceptNamespaces === true &&
    Array.isArray(acceptNamespaces) &&
    acceptNamespaces.length === 1 &&
    acceptNamespaces[0] === CCD_ACCOUNT_NAMESPACE
  ) {
    // a receipt of a native payment: no key is bound, so the one "namespace" is the account itself (never a configured policy)
    policy.acceptNamespaces = [CCD_ACCOUNT_NAMESPACE];
  } else if (acceptNamespaces !== undefined)
    policy.acceptNamespaces = parseAcceptNamespaces(acceptNamespaces);
  else if (options.requireAcceptNamespaces === true) throw new Error('policy.acceptNamespaces is required');
  if (modules !== undefined) {
    if (modules !== 'refuse' && modules !== 'record')
      throw new Error('policy.modules must be "refuse" or "record"');
    policy.modules = modules;
  }
  if (mandate !== undefined) {
    if (mandate !== 'off' && mandate !== 'enforce' && mandate !== 'require')
      throw new Error('policy.mandate must be "off", "enforce" or "require"');
    policy.mandate = mandate;
  }
  // The attestation policy. "off" is a configuration value that means "nothing": it is dropped, and never written to a receipt
  // (a receipt validator passes requireAcceptNamespaces, and there only "record" and "require" are valid).
  if (attestation !== undefined) {
    const inReceipt = options.requireAcceptNamespaces === true;
    if (attestation !== 'record' && attestation !== 'require' && !(attestation === 'off' && !inReceipt))
      throw new Error(
        inReceipt
          ? 'policy.attestation must be "record" or "require"'
          : 'policy.attestation must be "off", "record" or "require"',
      );
    if (attestation === 'off') {
      if (attestationRequirement !== undefined)
        throw new Error('policy.attestationRequirement must not be given with attestation "off"');
    } else {
      // in a receipt the two numbers are decimal strings (and are kept as written); in a configuration they are integers
      const parsed = inReceipt
        ? fromWireRequirement(attestationRequirement)
        : parseAttestationRequirement(attestationRequirement);
      if (!parsed.ok) throw new Error(`policy.attestationRequirement: ${parsed.why}`);
      policy.attestation = attestation;
      policy.attestationRequirement = inReceipt
        ? (attestationRequirement as Policy['attestationRequirement'])
        : parsed.requirement;
    }
  } else if (attestationRequirement !== undefined) {
    throw new Error('policy.attestationRequirement needs policy.attestation');
  }
  return policy;
}

/** Stable hash of a policy: sha256 of its RFC 8785 canonical form, lowercase hex. */
export function policyHash(
  policy: Omit<Policy, 'attestationRequirement'> & { attestationRequirement?: unknown },
): string {
  return canonicalHash(policy);
}
