import { secp256k1 } from '@noble/curves/secp256k1.js';
import { publicKeyToAddress } from 'viem/utils';
import type { AccountabilityAdvert } from './accountability.js';
import { ChainReadError } from './chain/pacer.js';
import type { BlockInfo, ChainReader } from './chain/reader.js';
import { decideNative, decideV2 } from './decide-v2.js';
import { bytesToHex, hexToBytes } from './bytes.js';
import { isNamespace, LEGACY_NAMESPACE } from './namespaces.js';
import { isTrustedModule, networkByGenesis, type RegistryRole, type TrustedModules } from './networks.js';
import {
  TESTNET_REGISTRY,
  readAgentByExternalReferenceExt,
  readAgentOfExt,
  readAgentWallet,
  readOwnerOfKey,
} from './registry.js';
import type { ReceiptRead, RegistryAddresses } from './types.js';
import { selectedOwner } from './types-v2.js';

// Payee resolution: before it signs, the paying agent asks whether the address it is about to pay is accountable to an owner.
//
// WHAT IT PROVES: that the payee address (the payTo of the chosen requirement) is tied, at a finalized block, to an Active agent
// that an identity-backed owner registered: on the EVM rail the advertised public key hashes to payTo, is bound in the key
// registry to an owner under the payment's namespace, and an Active agent of that same owner stands behind it; on the native
// rail the advertised agent is Active and its registered wallet is payTo.
//
// WHAT IT DOES NOT PROVE: that the seller who answered operates this endpoint. The advertisement is the seller's own claim, and
// anyone can copy a payee's address, key and agent token into their own advertisement. A copier's payment goes to the real
// owner's address, which does the paying agent no harm and gives the copier nothing; the check is about whom the money reaches,
// not about who is on the other end of the connection.

/** The two rails a payee can be paid on: an x402 EVM payment, or a native Concordium sponsored transaction. */
export const PAYEE_RAILS = ['evm', 'native'] as const;
export type PayeeRail = (typeof PAYEE_RAILS)[number];

export const PAYEE_REASONS = [
  'accountable',
  'payee_not_advertised',
  'payee_rail_not_advertised',
  'payee_namespace_mismatch',
  'payee_key_mismatch',
  'payee_token_mismatch',
  'payee_other_network',
  'module_untrusted',
  // the reasons of the gate's own decision, for a payee that is not an accountable agent
  'key_not_bound',
  'key_bound_no_active_agent',
  'key_revoked',
  'owner_mismatch',
  'binding_conflict',
  'wallet_mismatch',
] as const;
export type PayeeReason = (typeof PAYEE_REASONS)[number];

const PAYEE_REASON_SET: ReadonlySet<string> = new Set(PAYEE_REASONS);
/**
 * The reason of a refusal by the gate's own decision, as a payee reason. A decision made here has an empty policy, so it can refuse
 * only for the reasons of PAYEE_REASONS (the other verdict reasons come from a mandate, an attestation, a payment, a chain read
 * or a pin, none of which is in play). If a decision ever names another, that is a defect in this file: it fails loudly, and does not
 * pass on as text a reason that no summary or specification knows.
 */
export function payeeReasonOf(reason: string): PayeeReason {
  if (PAYEE_REASON_SET.has(reason)) return reason as PayeeReason;
  throw new Error(`payee resolution: the gate refused for a reason a payee cannot have (${reason})`);
}

export interface PayeeResolution {
  rail: PayeeRail;
  /** True only when the payee is an Active agent of an owner, bound to payTo as described above. */
  accountable: boolean;
  /** One of PAYEE_REASONS: the compiler refuses a reason outside the set. */
  reason: PayeeReason;
  payTo: string;
  /** The owner of the payee's agent, when it is accountable. */
  owner: string | null;
  /** The payee agent's token id, when it is accountable. */
  token: string | null;
  /** The namespace the payee's key is bound under (EVM) or null. */
  namespace: string | null;
  /** The finalized block it was resolved at, or null when nothing was read. */
  block: { height: string; hash: string } | null;
  /** Every contract read made, in the form a receipt records them (parameter and return bytes, by hex). */
  reads: PayeeRead[];
}

export type PayeeRead = Omit<ReceiptRead, 'id'> & { id: string };

export interface ResolvePayeeInput {
  reader: ChainReader;
  advert: AccountabilityAdvert;
  /** The chosen requirement: its network picks the rail, and its payTo is the address to be resolved. */
  network: string;
  payTo: string;
  registry?: RegistryAddresses;
  trustedModules?: TrustedModules;
  block?: BlockInfo;
}

const ROLES: RegistryRole[] = ['keyRegistry', 'agentRegistry'];
const sameContract = (
  a: { index: string; subindex: string },
  b: { index: string; subindex: string },
): boolean => a.index === b.index && a.subindex === b.subindex;

/** The EVM address a compressed secp256k1 public key hashes to, or null when it is not a valid key. */
export function addressOfCompressedKey(compressedHex: string): string | null {
  if (!/^0[23][0-9a-f]{64}$/.test(compressedHex)) return null;
  try {
    const uncompressed = secp256k1.Point.fromBytes(hexToBytes(compressedHex)).toBytes(false);
    return publicKeyToAddress(`0x${bytesToHex(uncompressed)}`);
  } catch {
    return null;
  }
}

const refused = (
  base: Omit<PayeeResolution, 'accountable' | 'reason' | 'owner' | 'token' | 'namespace' | 'block' | 'reads'>,
  reason: PayeeReason,
  extra: Partial<PayeeResolution> = {},
): PayeeResolution => ({
  ...base,
  accountable: false,
  reason,
  owner: null,
  token: null,
  namespace: null,
  block: null,
  reads: [],
  ...extra,
});

/**
 * Resolves the address the agent is about to pay. It makes no decision about the payment: the caller (the agent, with its
 * policy "off", "record" or "require") decides what a payee that is not accountable means. A chain read that fails throws.
 */
export async function resolvePayee(input: ResolvePayeeInput): Promise<PayeeResolution> {
  const rail = input.network.startsWith('ccd:') ? 'native' : 'evm';
  const base = { rail, payTo: input.payTo } as const;
  const payee = input.advert.payee;
  if (payee === null) return refused(base, 'payee_not_advertised');
  const claim = rail === 'native' ? payee.native : payee.evm;
  if (claim === undefined) return refused(base, 'payee_rail_not_advertised');

  // 1. offline, before any read: what the seller claims has to hold together
  let evmKey: { namespace: string; publicKey: string } | null = null;
  if (rail === 'evm') {
    const evm = payee.evm!;
    if (evm.namespace !== input.network || evm.namespace === LEGACY_NAMESPACE || !isNamespace(evm.namespace))
      return refused(base, 'payee_namespace_mismatch');
    const address = addressOfCompressedKey(evm.publicKey);
    if (address === null || address.toLowerCase() !== input.payTo.toLowerCase())
      return refused(base, 'payee_key_mismatch');
    evmKey = { namespace: evm.namespace, publicKey: evm.publicKey };
  }

  // 2. the chain, at a finalized block: the same registries and modules this agent trusts, then the registry reads
  const registry = input.registry ?? TESTNET_REGISTRY;
  const genesisHash = await input.reader.genesisHash();
  const adv = input.advert.concordium;
  if (
    adv.genesisHash !== genesisHash ||
    !sameContract(adv.keyRegistry, registry.keyRegistry) ||
    !sameContract(adv.agentRegistry, registry.agentRegistry)
  )
    return refused(base, 'payee_other_network');
  const block = input.block ?? (await input.reader.finalizedBlock());
  if (!block.finalized)
    throw new ChainReadError('block_unavailable', 'the reader returned a block that is not finalized');
  const blockRef = { height: block.height, hash: block.hash };
  const trusted = input.trustedModules ??
    networkByGenesis(genesisHash)?.trustedModules ?? { keyRegistry: [], agentRegistry: [] };
  const moduleRefs = await Promise.all(
    ROLES.map((role) => input.reader.moduleRefAt(registry[role], block.hash)),
  );
  // a payee is judged only by registries whose modules this agent trusts: there is no "record" for this
  if (ROLES.some((role, i) => !isTrustedModule(trusted, role, moduleRefs[i] as string)))
    return refused(base, 'module_untrusted', { block: blockRef });

  if (rail === 'native') {
    const token = payee.native!.agentToken;
    const agent = await readAgentOfExt(input.reader, registry, token, block.hash);
    const reads: PayeeRead[] = [agent.read];
    let wallet: string | null | undefined;
    if (agent.record?.status === 'Active') {
      const read = await readAgentWallet(input.reader, registry, token, block.hash);
      reads.push(read.read);
      wallet = read.record.wallet;
    }
    // the same explicit native decision the gate makes, with the address to be paid as the account that must be the wallet
    const decision = decideNative({ agent: agent.record, wallet, sender: input.payTo, policy: {} });
    if (decision.verdict.decision !== 'accept')
      return refused(base, payeeReasonOf(decision.verdict.reason), { block: blockRef, reads });
    return {
      ...base,
      accountable: true,
      reason: 'accountable',
      owner: selectedOwner(decision.decoded.selected!),
      token: decision.decoded.selected!.tokenId,
      namespace: null,
      block: blockRef,
      reads,
    };
  }

  const key = evmKey!;
  const [owner, agent] = await Promise.all([
    readOwnerOfKey(input.reader, registry, key.publicKey, block.hash, key.namespace),
    readAgentByExternalReferenceExt(input.reader, registry, key.publicKey, block.hash, key.namespace),
  ]);
  const reads: PayeeRead[] = [owner.read, agent.read];
  // the decision the gate makes for a key, under the one namespace of the payment
  const decision = decideV2({
    views: [{ namespace: key.namespace, key: owner.record, agent: agent.record }],
    policy: {},
  });
  if (decision.verdict.decision !== 'accept')
    return refused(base, payeeReasonOf(decision.verdict.reason), {
      block: blockRef,
      reads,
      namespace: key.namespace,
    });
  const selected = decision.decoded.selected!;
  // the agent the seller names has to be the agent that stands behind the key
  if (selected.tokenId !== payee.evm!.agentToken)
    return refused(base, 'payee_token_mismatch', { block: blockRef, reads, namespace: key.namespace });
  return {
    ...base,
    accountable: true,
    reason: 'accountable',
    owner: selectedOwner(selected),
    token: selected.tokenId,
    namespace: key.namespace,
    block: blockRef,
    reads,
  };
}
