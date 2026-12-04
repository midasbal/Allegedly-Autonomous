import type { BlockInfo, ChainReader } from './chain/reader.js';
import { decideV2, referenceOwnerV2, type NamespaceView } from './decide-v2.js';
import { isTrustedModule, type RegistryRole, type TrustedModules } from './networks.js';
import {
  readAgentByExternalReferenceExt,
  readAgentOf,
  readOwnerOfKey,
  type AgentRecord,
} from './registry.js';
import { classifyContext } from './resolver.js';
import type { ContextClassification, RegistryAddresses } from './types.js';
import type { DecodedV2, VerdictV2 } from './types-v2.js';

const ROLES: RegistryRole[] = ['keyRegistry', 'agentRegistry'];

/** The module a registry runs at the pinned block, and whether the trusted set holds it. */
export interface RegistryModuleStatus {
  registry: RegistryRole;
  moduleRef: string;
  trusted: boolean;
}

export interface KeyStatusInput {
  reader: ChainReader;
  registry: RegistryAddresses;
  /** The compressed secp256k1 public key, 66 lowercase hex characters. */
  publicKey: string;
  /** The namespaces to read, most specific first. */
  namespaces: readonly string[];
  /**
   * With a trusted set, the module of each registry is read at the pinned block and compared with it: nothing is read from a
   * registry whose module is not in the set, and the verdict is module_untrusted. Without one, no module check is made.
   */
  trustedModules?: TrustedModules;
  /** Pin this finalized block. Default: the last finalized block. */
  block?: BlockInfo;
  /** A token id from an earlier relationship, used only to explain a refusal. */
  priorToken?: string;
  /** The owner an earlier relationship referred to (by default the key's owner). */
  expectedOwner?: string;
}

export interface KeyStatusContext {
  token: string;
  classification: ContextClassification;
  reason: string | null;
}

export interface KeyStatus {
  block: BlockInfo;
  /** Present when a trusted set was given. */
  modules: RegistryModuleStatus[] | null;
  /** One view per namespace read, in the order asked. Empty when the module check refused. */
  views: NamespaceView[];
  decoded: DecodedV2 | null;
  verdict: VerdictV2;
  /** Why the relationship is not live, when it is not and an agent explains it. */
  context: KeyStatusContext | null;
}

/**
 * The state of one key at one finalized block, under every namespace asked, and the verdict the gate would reach on it. The reads
 * are the ones the resolver makes (ownerOfKey and agentByExternalReference per namespace) and are decided by the same decideV2.
 * Nothing is signed, sent or written.
 */
export async function readKeyStatus(input: KeyStatusInput): Promise<KeyStatus> {
  const { reader, registry } = input;
  const block = input.block ?? (await reader.finalizedBlock());
  if (!block.finalized) throw new Error('the reader returned a block that is not finalized');

  let modules: RegistryModuleStatus[] | null = null;
  if (input.trustedModules !== undefined) {
    const trusted = input.trustedModules;
    const refs = await Promise.all(ROLES.map((role) => reader.moduleRefAt(registry[role], block.hash)));
    modules = ROLES.map((role, i) => ({
      registry: role,
      moduleRef: refs[i] as string,
      trusted: isTrustedModule(trusted, role, refs[i] as string),
    }));
    const untrusted = modules.find((m) => !m.trusted);
    if (untrusted !== undefined) {
      return {
        block,
        modules,
        views: [],
        decoded: null,
        verdict: {
          decision: 'refuse',
          reason: 'module_untrusted',
          detail: { registry: untrusted.registry, moduleRef: untrusted.moduleRef },
        },
        context: null,
      };
    }
  }

  const views: NamespaceView[] = await Promise.all(
    input.namespaces.map(async (namespace) => {
      const [owner, agent] = await Promise.all([
        readOwnerOfKey(reader, registry, input.publicKey, block.hash, namespace),
        readAgentByExternalReferenceExt(reader, registry, input.publicKey, block.hash, namespace),
      ]);
      return { namespace, key: owner.record, agent: agent.record };
    }),
  );
  const decision = decideV2({ views, policy: {} });
  // An agent that is no longer Active but is still returned is the first thing to explain; otherwise the caller's token.
  let explained: AgentRecord | null =
    views.find((v) => v.agent !== null && v.agent.status !== 'Active')?.agent ?? null;
  if (decision.verdict.decision === 'refuse' && explained === null && input.priorToken !== undefined) {
    try {
      explained = (await readAgentOf(reader, registry, input.priorToken, block.hash)).record;
    } catch {
      explained = null;
    }
  }
  const context: KeyStatusContext | null =
    decision.verdict.decision === 'refuse' && explained !== null
      ? {
          token: explained.tokenId,
          // Which owner the relationship refers to decides between "transferred" and "unlinked": the owner the caller
          // expects, or else the owner of the key.
          classification: classifyContext({
            record: explained,
            referenceOwner: input.expectedOwner ?? referenceOwnerV2(views, {}),
          }),
          reason: explained.revocationReason,
        }
      : null;
  return { block, modules, views, decoded: decision.decoded, verdict: decision.verdict, context };
}
