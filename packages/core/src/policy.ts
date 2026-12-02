import { canonicalHash } from './canonical-json.js';
import { parseAcceptNamespaces } from './namespaces.js';
import type { Policy } from './types.js';

const CAIP2 = /^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,64}$/;
const CCD_ACCOUNT = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
const TOKEN_ID = /^[0-9a-f]{16}$/;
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
  const { acceptNamespaces, modules, ...rest } = input as Record<string, unknown>;
  const policy = parsePolicy(rest);
  if (acceptNamespaces !== undefined) policy.acceptNamespaces = parseAcceptNamespaces(acceptNamespaces);
  else if (options.requireAcceptNamespaces === true) throw new Error('policy.acceptNamespaces is required');
  if (modules !== undefined) {
    if (modules !== 'refuse' && modules !== 'record')
      throw new Error('policy.modules must be "refuse" or "record"');
    policy.modules = modules;
  }
  return policy;
}

/** Stable hash of a policy: sha256 of its RFC 8785 canonical form, lowercase hex. */
export function policyHash(policy: Policy): string {
  return canonicalHash(policy);
}
