import type { AgentRecordExt } from './registry.js';
import type { KeyRecord } from './registry.js';
import type { PinResult, Policy } from './types.js';
import type { ConflictRecord, DecodedMatch, DecodedV2, PinResultV2, VerdictV2 } from './types-v2.js';

/** What the registries returned for one accepted namespace: the key record and the agent for that key. */
export interface NamespaceView {
  namespace: string;
  key: KeyRecord | null;
  agent: AgentRecordExt | null;
}

export interface DecisionV2 {
  verdict: VerdictV2;
  pin: PinResultV2;
  decoded: DecodedV2;
}

const toMatch = (v: NamespaceView): DecodedMatch => ({
  namespace: v.namespace,
  keyOwner: v.key?.owner ?? null,
  keyStatus: v.key?.status ?? null,
  agentOwner: v.agent?.owner ?? null,
  agentStatus: v.agent?.status ?? null,
  tokenId: v.agent?.tokenId ?? null,
});

const NOTHING_SELECTED = {
  selected: null,
  agentUri: null,
  metadataHash: null,
  agentWallet: null,
  agentWalletIsOwner: null,
} as const;

/**
 * The accountability decision over every accepted namespace, as a pure function of what the registries returned at one
 * block. `views` is in policy order: the first namespace is the most specific. The order never changes whether a payment
 * is accepted or which reason a refusal gets; it only decides which namespace is reported as the matched one when more
 * than one qualifies.
 *
 * 1. Conflict. If two namespaces hold key records (any status) with different owners and at least one of those records
 *    is Active, the key does not name one accountable owner, so refuse `binding_conflict`.
 * 2. Otherwise select the most specific namespace that has an Active key record and an Active agent owned by the key's
 *    owner. A configured pin is checked last and only ever narrows an accept.
 * 3. Otherwise refuse with the reason the single-namespace decision gives: key_not_bound (no record anywhere),
 *    key_revoked (records, none Active), owner_mismatch (an Active key whose Active agent has another owner, in any
 *    namespace) or key_bound_no_active_agent.
 *
 * Records in other namespaces under the same owner (a key-only binding, a revoked legacy binding, a second agent) are
 * recorded in `decoded.matches` and are never a conflict.
 */
export function decideV2(input: { views: NamespaceView[]; policy: Pick<Policy, 'pin'> }): DecisionV2 {
  const { views, policy } = input;
  const matches = views.map(toMatch);
  const noPin: PinResult = { result: 'none' };
  const refuse = (
    reason: 'key_not_bound' | 'key_revoked' | 'key_bound_no_active_agent' | 'owner_mismatch',
  ): DecisionV2 => ({
    verdict: { decision: 'refuse', reason },
    pin: noPin,
    decoded: { matches, ...NOTHING_SELECTED },
  });

  const keyed = views.filter((v): v is NamespaceView & { key: KeyRecord } => v.key !== null);

  // 1. conflict
  const owners = new Set(keyed.map((v) => v.key.owner));
  if (owners.size > 1 && keyed.some((v) => v.key.status === 'Active')) {
    const records: ConflictRecord[] = keyed.map((v) => ({
      namespace: v.namespace,
      owner: v.key.owner,
      status: v.key.status,
    }));
    return {
      verdict: { decision: 'refuse', reason: 'binding_conflict', detail: { records } },
      pin: noPin,
      decoded: { matches, ...NOTHING_SELECTED },
    };
  }

  // 2. the most specific namespace with an Active key and an Active agent of the same owner
  const chosen = views.find(
    (v): v is NamespaceView & { key: KeyRecord; agent: AgentRecordExt } =>
      v.key !== null &&
      v.key.status === 'Active' &&
      v.agent !== null &&
      v.agent.status === 'Active' &&
      v.agent.owner === v.key.owner,
  );
  if (chosen !== undefined) {
    const decoded: DecodedV2 = {
      matches,
      selected: { namespace: chosen.namespace, keyOwner: chosen.key.owner, tokenId: chosen.agent.tokenId },
      agentUri: chosen.agent.agentUri,
      metadataHash: chosen.agent.metadataHash,
      agentWallet: chosen.agent.agentWallet,
      agentWalletIsOwner:
        chosen.agent.agentWallet === null ? null : chosen.agent.agentWallet === chosen.agent.owner,
    };
    const pin = policy.pin;
    // A continuation is only ever to the owner it names. Without one there is nothing to compare, so it is refused.
    if (pin?.continuedFrom !== undefined && pin.expectedOwner === undefined) {
      const detail = {
        field: 'owner' as const,
        expected: 'an owner for the continuation',
        got: chosen.key.owner,
      };
      return {
        verdict: { decision: 'refuse', reason: 'pin_mismatch', detail },
        pin: { result: 'fail', ...detail },
        decoded,
      };
    }
    if (pin?.expectedOwner !== undefined && pin.expectedOwner !== chosen.key.owner) {
      const detail = { field: 'owner' as const, expected: pin.expectedOwner, got: chosen.key.owner };
      return {
        verdict: { decision: 'refuse', reason: 'pin_mismatch', detail },
        pin: { result: 'fail', ...detail },
        decoded,
      };
    }
    if (pin?.expectedToken !== undefined && pin.expectedToken !== chosen.agent.tokenId) {
      const detail = { field: 'token' as const, expected: pin.expectedToken, got: chosen.agent.tokenId };
      return {
        verdict: { decision: 'refuse', reason: 'pin_mismatch', detail },
        pin: { result: 'fail', ...detail },
        decoded,
      };
    }
    // A pin that names the previous signer is a continued relationship: the owner (and the token) are the ones that
    // signer was pinned to, and this signer carries them on. It never crosses owners: the owner check above ran first.
    const passed: PinResultV2 =
      pin === undefined
        ? noPin
        : pin.continuedFrom !== undefined
          ? { result: 'continued', previousSigner: pin.continuedFrom }
          : { result: 'pass' };
    return { verdict: { decision: 'accept', reason: 'accountable' }, pin: passed, decoded };
  }

  // 3. the existing reasons
  if (keyed.length === 0) return refuse('key_not_bound');
  const activeKeys = keyed.filter((v) => v.key.status === 'Active');
  if (activeKeys.length === 0) return refuse('key_revoked');
  const mismatch = activeKeys.some(
    (v) => v.agent !== null && v.agent.status === 'Active' && v.agent.owner !== v.key.owner,
  );
  return refuse(mismatch ? 'owner_mismatch' : 'key_bound_no_active_agent');
}

/**
 * The owner a refused payment's context is judged against: a pinned owner, else the owner of the first Active key
 * record in policy order, else of the first key record, else none.
 */
export function referenceOwnerV2(views: NamespaceView[], policy: Pick<Policy, 'pin'>): string | null {
  if (policy.pin?.expectedOwner !== undefined) return policy.pin.expectedOwner;
  const active = views.find((v) => v.key?.status === 'Active');
  return active?.key?.owner ?? views.find((v) => v.key !== null)?.key?.owner ?? null;
}
