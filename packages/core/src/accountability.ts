import {
  fromWireRequirement,
  parseAttestationRequirement,
  type AttestationRequirement,
} from './attestation.js';
import { ChainReadError } from './chain/pacer.js';
import { ACCOUNTABILITY_EXTENSION_KEY } from './extension-key.js';
import type { BlockInfo, ChainReader } from './chain/reader.js';
import { decideNative, decideV2, type NamespaceView } from './decide-v2.js';
import { MANDATE_KEY, applyMandate, type MandatePayment } from './mandate.js';
import { isNamespace } from './namespaces.js';
import { isTrustedModule, networkByGenesis, type RegistryRole, type TrustedModules } from './networks.js';
import { effectivePolicy } from './resolver-v2.js';
import {
  TESTNET_REGISTRY,
  readAgentByExternalReferenceExt,
  readAgentOfExt,
  readAgentWallet,
  readMetadata,
  readOwnerOfKey,
} from './registry.js';
import type { ContractId, Policy, RegistryAddresses } from './types.js';
import { selectedOwner, type DecodedV2, type VerdictV2 } from './types-v2.js';

// Accountability requirements as an x402 v2 extension. A seller that runs the gate says, in its PaymentRequired, what it will
// check about the key that pays: the Concordium network and registries, the namespaces it accepts, its mandate and module
// policy. A paying agent reads that BEFORE it signs anything and resolves itself against it, so it learns it would be refused
// without having signed an authorization. This file holds the advertisement, its strict parser, and the agent's preflight.
//
// The extension informs and never changes a payment: it carries no payTo, no amount, no scheme and no network of the payment.

/** The key under which the seller declares the extension, in PaymentRequired.extensions. */
export { ACCOUNTABILITY_EXTENSION_KEY };
export const ACCOUNTABILITY_SPEC_VERSION = '1';

/** What a seller advertises. Every field is STATIC: it is the seller's configuration, the same on every response. */
export interface AccountabilityAdvert {
  specVersion: typeof ACCOUNTABILITY_SPEC_VERSION;
  concordium: {
    /** CAIP-2 chain id: `ccd:` and the first 32 hex characters of the genesis hash. */
    network: string;
    genesisHash: string;
    keyRegistry: ContractId;
    agentRegistry: ContractId;
  };
  /** The namespaces the gate reads the key under, in its order. */
  acceptNamespaces: string[];
  mandate: 'off' | 'enforce' | 'require';
  modules: 'refuse' | 'record';
  /**
   * The seller's own accountability, so a payer can check who it pays before it signs (see payee.ts): the agent that stands
   * behind the address the seller asks to be paid at. Null: the seller names none. Static, like the rest: it is configuration.
   * It is the seller's CLAIM; the payer checks it against the chain and against the payTo of the requirement it chose.
   */
  payee: AdvertPayee | null;
  /**
   * What the seller asks of the agent's owner, when it checks attestations: whether a missing or failed attestation refuses
   * ("require") or is only recorded ("record"), which statements it must show, and how old its context block may be. Absent
   * when the policy is "off", so an advertisement for a seller that does not ask is exactly what it was before attestations.
   */
  attestation?: { policy: 'record' | 'require' } & AttestationRequirement;
  /**
   * The payment rails the seller takes, when it takes more than the EVM one. Absent means the EVM rail alone, as before the
   * native rail. A native rail names the assets it takes (`CCD`, or a protocol-level token id), and a payer on it names its
   * agent at extensions["allegedly-autonomous"].agentToken, because it has no key to look an agent up by.
   */
  rails?: AdvertRail[];
}

/**
 * Who stands behind the seller's payTo, per rail. EVM: the compressed secp256k1 key whose address is the EVM payTo, the namespace
 * it is bound under in the key registry (the payment's own: eip155:<chain id>), and the agent token the seller says stands behind
 * it. Native: only the agent token, whose registered wallet is the seller's Concordium payTo. At least one of the two.
 */
export interface AdvertPayee {
  evm?: { namespace: string; publicKey: string; agentToken: string };
  native?: { agentToken: string };
}

export type AdvertRailKind = 'evm-exact-eip3009' | 'ccd-exact-sponsored-v1';

export interface AdvertRail {
  kind: AdvertRailKind;
  /** The CAIP-2 network of the rail. */
  network: string;
  /** Only for the native rail: the assets accepted. */
  assets?: string[];
}

/** The advertisement a seller with this gate policy makes, for a payment on `paymentNetwork` (an eip155 chain id). */
export function buildAdvert(input: {
  policy: Policy;
  paymentNetwork: string;
  genesisHash: string;
  registry: RegistryAddresses;
  /** The rails the seller takes, in the order it lists them. Leave it out for the EVM rail alone. */
  rails?: AdvertRail[];
  /** Who stands behind the seller's payTo. Leave it out for none (`payee: null`, as before). */
  payee?: AdvertPayee;
}): AccountabilityAdvert {
  const effective = effectivePolicy(input.policy, input.paymentNetwork);
  return {
    specVersion: ACCOUNTABILITY_SPEC_VERSION,
    concordium: {
      network: `ccd:${input.genesisHash.slice(0, 32)}`,
      genesisHash: input.genesisHash,
      keyRegistry: { index: input.registry.keyRegistry.index, subindex: input.registry.keyRegistry.subindex },
      agentRegistry: {
        index: input.registry.agentRegistry.index,
        subindex: input.registry.agentRegistry.subindex,
      },
    },
    acceptNamespaces: [...effective.acceptNamespaces],
    mandate: effective.mandate ?? 'off',
    modules: effective.modules ?? 'refuse',
    payee:
      input.payee === undefined
        ? null
        : {
            ...(input.payee.evm ? { evm: { ...input.payee.evm } } : {}),
            ...(input.payee.native ? { native: { ...input.payee.native } } : {}),
          },
    // The advertisement keeps JSON integers (maxAgeSeconds, years): it is not hashed into a receipt, and an integer is what
    // an agent's JSON Schema and a person writing a requirement file expect. Only the receipt writes them as strings.
    ...(effective.attestation !== undefined && effective.attestationRequirement !== undefined
      ? (() => {
          const numeric = fromWireRequirement(effective.attestationRequirement);
          return numeric.ok ? { attestation: { policy: effective.attestation, ...numeric.requirement } } : {};
        })()
      : {}),
    ...(input.rails !== undefined && input.rails.length > 0
      ? { rails: input.rails.map((r) => ({ ...r, ...(r.assets ? { assets: [...r.assets] } : {}) })) }
      : {}),
  };
}

/** The JSON Schema for the advertisement, which an x402 extension carries beside its `info`. */
export const ADVERT_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: ['specVersion', 'concordium', 'acceptNamespaces', 'mandate', 'modules', 'payee'],
  properties: {
    specVersion: { const: ACCOUNTABILITY_SPEC_VERSION },
    concordium: {
      type: 'object',
      additionalProperties: false,
      required: ['network', 'genesisHash', 'keyRegistry', 'agentRegistry'],
      properties: {
        network: { type: 'string', pattern: '^ccd:[0-9a-f]{32}$' },
        genesisHash: { type: 'string', pattern: '^[0-9a-f]{64}$' },
        keyRegistry: { $ref: '#/$defs/contract' },
        agentRegistry: { $ref: '#/$defs/contract' },
      },
    },
    acceptNamespaces: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } },
    mandate: { enum: ['off', 'enforce', 'require'] },
    modules: { enum: ['refuse', 'record'] },
    payee: {
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          additionalProperties: false,
          minProperties: 1,
          properties: {
            evm: {
              type: 'object',
              additionalProperties: false,
              required: ['namespace', 'publicKey', 'agentToken'],
              properties: {
                namespace: { type: 'string', pattern: '^eip155:[0-9]{1,20}$' },
                publicKey: { type: 'string', pattern: '^0[23][0-9a-f]{64}$' },
                agentToken: { type: 'string', pattern: '^[0-9a-f]{16}$' },
              },
            },
            native: {
              type: 'object',
              additionalProperties: false,
              required: ['agentToken'],
              properties: { agentToken: { type: 'string', pattern: '^[0-9a-f]{16}$' } },
            },
          },
        },
      ],
    },
    rails: {
      type: 'array',
      minItems: 1,
      maxItems: 4,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'network'],
        properties: {
          kind: { enum: ['evm-exact-eip3009', 'ccd-exact-sponsored-v1'] },
          network: { type: 'string', pattern: '^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,64}$' },
          assets: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            uniqueItems: true,
            items: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,128}$' },
          },
        },
      },
    },
    attestation: {
      type: 'object',
      additionalProperties: false,
      required: ['policy', 'maxAgeSeconds', 'statements'],
      properties: {
        policy: { enum: ['record', 'require'] },
        maxAgeSeconds: { type: 'integer', minimum: 1, maximum: 2592000 },
        statements: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          items: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                required: ['type', 'years'],
                properties: {
                  type: { const: 'minAge' },
                  years: { type: 'integer', minimum: 1, maximum: 150 },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                required: ['type'],
                properties: { type: { const: 'idNotExpired' } },
              },
              {
                type: 'object',
                additionalProperties: false,
                required: ['type', 'countries'],
                properties: {
                  type: { const: 'countryIn' },
                  countries: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 32,
                    uniqueItems: true,
                    items: { type: 'string', pattern: '^[A-Z]{2}$' },
                  },
                },
              },
            ],
          },
        },
      },
    },
  },
  $defs: {
    contract: {
      type: 'object',
      additionalProperties: false,
      required: ['index', 'subindex'],
      properties: {
        index: { type: 'string', pattern: '^[0-9]{1,20}$' },
        subindex: { type: 'string', pattern: '^[0-9]{1,20}$' },
      },
    },
  },
} as const;

/** The value the seller puts at `extensions["allegedly-autonomous"]`: the x402 convention of an `info` and its `schema`. */
export const advertAsExtension = (
  advert: AccountabilityAdvert,
): { info: AccountabilityAdvert; schema: typeof ADVERT_SCHEMA } => ({
  info: advert,
  schema: ADVERT_SCHEMA,
});

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const UINT = /^[0-9]{1,20}$/;

function contractOf(value: unknown): ContractId | null {
  if (!isObject(value) || typeof value['index'] !== 'string' || typeof value['subindex'] !== 'string')
    return null;
  if (!UINT.test(value['index']) || !UINT.test(value['subindex'])) return null;
  return { index: value['index'], subindex: value['subindex'] };
}

export type AdvertParse = { ok: true; advert: AccountabilityAdvert } | { ok: false; why: string };

const TOKEN_HEX = /^[0-9a-f]{16}$/;
const COMPRESSED_KEY = /^0[23][0-9a-f]{64}$/;
const EVM_NAMESPACE = /^eip155:[0-9]{1,20}$/;

/** The payee of an advertisement, strictly: null, or an object that has an `evm` and/or a `native` claim and nothing else. */
function parsePayee(value: unknown): { ok: true; payee: AdvertPayee | null } | { ok: false; why: string } {
  if (value === null) return { ok: true, payee: null };
  if (!isObject(value)) return { ok: false, why: 'payee is neither null nor an object' };
  const keys = Object.keys(value);
  if (keys.length === 0 || keys.some((k) => k !== 'evm' && k !== 'native'))
    return { ok: false, why: 'payee holds an evm and/or a native claim and nothing else' };
  const out: AdvertPayee = {};
  if ('evm' in value) {
    const e = value['evm'];
    if (!isObject(e) || Object.keys(e).some((k) => !['namespace', 'publicKey', 'agentToken'].includes(k)))
      return {
        ok: false,
        why: 'payee.evm holds a namespace, a publicKey and an agentToken and nothing else',
      };
    if (typeof e['namespace'] !== 'string' || !EVM_NAMESPACE.test(e['namespace']))
      return { ok: false, why: 'payee.evm.namespace is not eip155:<chain id>' };
    if (typeof e['publicKey'] !== 'string' || !COMPRESSED_KEY.test(e['publicKey']))
      return { ok: false, why: 'payee.evm.publicKey is not a compressed secp256k1 key in lowercase hex' };
    if (typeof e['agentToken'] !== 'string' || !TOKEN_HEX.test(e['agentToken']))
      return { ok: false, why: 'payee.evm.agentToken is not 16 lowercase hex characters' };
    out.evm = { namespace: e['namespace'], publicKey: e['publicKey'], agentToken: e['agentToken'] };
  }
  if ('native' in value) {
    const n = value['native'];
    if (!isObject(n) || Object.keys(n).some((k) => k !== 'agentToken'))
      return { ok: false, why: 'payee.native holds an agentToken and nothing else' };
    if (typeof n['agentToken'] !== 'string' || !TOKEN_HEX.test(n['agentToken']))
      return { ok: false, why: 'payee.native.agentToken is not 16 lowercase hex characters' };
    out.native = { agentToken: n['agentToken'] };
  }
  return { ok: true, payee: out };
}

/**
 * Reads what a seller advertised, as untrusted input. It accepts the extension value (`{info, schema}`) or the bare info.
 * Only the known fields are read, each strictly, and an unknown field, a wrong type or a version it does not know is refused:
 * an agent never acts on an advertisement it does not fully understand. It never throws.
 */
export function parseAdvert(value: unknown): AdvertParse {
  const info = isObject(value) && Object.prototype.hasOwnProperty.call(value, 'info') ? value['info'] : value;
  if (!isObject(info)) return { ok: false, why: 'the advertisement is not an object' };
  const allowed = [
    'specVersion',
    'concordium',
    'acceptNamespaces',
    'mandate',
    'modules',
    'payee',
    'attestation',
    'rails',
  ];
  const unknown = Object.keys(info).find((k) => !allowed.includes(k));
  if (unknown !== undefined)
    return { ok: false, why: `the advertisement has an unknown field ${unknown.slice(0, 40)}` };
  if (info['specVersion'] !== ACCOUNTABILITY_SPEC_VERSION)
    return { ok: false, why: 'the advertisement has a version this agent does not know' };
  const c = info['concordium'];
  if (!isObject(c)) return { ok: false, why: 'the advertisement names no Concordium network' };
  const keyRegistry = contractOf(c['keyRegistry']);
  const agentRegistry = contractOf(c['agentRegistry']);
  const genesis = c['genesisHash'];
  if (keyRegistry === null || agentRegistry === null)
    return { ok: false, why: 'the advertised registries are not valid contract addresses' };
  if (typeof genesis !== 'string' || !/^[0-9a-f]{64}$/.test(genesis))
    return { ok: false, why: 'the advertised genesis hash is not a hash' };
  if (c['network'] !== `ccd:${genesis.slice(0, 32)}`)
    return { ok: false, why: 'the advertised network does not match its genesis hash' };
  const namespaces = info['acceptNamespaces'];
  if (
    !Array.isArray(namespaces) ||
    namespaces.length < 1 ||
    namespaces.length > 8 ||
    !namespaces.every((n) => typeof n === 'string' && isNamespace(n))
  )
    return { ok: false, why: 'acceptNamespaces is not a list of 1 to 8 namespaces' };
  if (new Set(namespaces).size !== namespaces.length)
    return { ok: false, why: 'acceptNamespaces repeats a namespace' };
  const mandate = info['mandate'];
  const modules = info['modules'];
  if (mandate !== 'off' && mandate !== 'enforce' && mandate !== 'require')
    return { ok: false, why: 'mandate is not off, enforce or require' };
  if (modules !== 'refuse' && modules !== 'record')
    return { ok: false, why: 'modules is not refuse or record' };
  const payee = parsePayee(info['payee']);
  if (!payee.ok) return { ok: false, why: payee.why };
  let attestation: AccountabilityAdvert['attestation'];
  if ('attestation' in info) {
    const a = info['attestation'];
    if (!isObject(a)) return { ok: false, why: 'attestation is not an object' };
    const { policy: mode, ...requirement } = a;
    if (mode !== 'record' && mode !== 'require')
      return { ok: false, why: 'attestation.policy is not record or require' };
    const parsed = parseAttestationRequirement(requirement);
    if (!parsed.ok) return { ok: false, why: `attestation: ${parsed.why}` };
    attestation = { policy: mode, ...parsed.requirement };
  }
  let rails: AdvertRail[] | undefined;
  if ('rails' in info) {
    const list = info['rails'];
    if (!Array.isArray(list) || list.length < 1 || list.length > 4)
      return { ok: false, why: 'rails is not a list of 1 to 4 rails' };
    rails = [];
    for (const entry of list) {
      if (!isObject(entry) || Object.keys(entry).some((k) => !['kind', 'network', 'assets'].includes(k)))
        return { ok: false, why: 'a rail is not an object with a kind, a network and optional assets' };
      const kind = entry['kind'];
      const network = entry['network'];
      if (kind !== 'evm-exact-eip3009' && kind !== 'ccd-exact-sponsored-v1')
        return { ok: false, why: 'a rail has a kind this agent does not know' };
      if (typeof network !== 'string' || !/^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,64}$/.test(network))
        return { ok: false, why: 'a rail names no valid network' };
      let assets: string[] | undefined;
      if ('assets' in entry) {
        const a = entry['assets'];
        if (
          !Array.isArray(a) ||
          a.length < 1 ||
          a.length > 8 ||
          !a.every((x) => typeof x === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(x)) ||
          new Set(a).size !== a.length
        )
          return { ok: false, why: 'a rail has assets that are not a list of 1 to 8 distinct asset ids' };
        assets = a as string[];
      }
      if (kind === 'ccd-exact-sponsored-v1' && (assets === undefined || !network.startsWith('ccd:')))
        return { ok: false, why: 'a native rail names a ccd: network and its assets' };
      if (kind === 'evm-exact-eip3009' && (assets !== undefined || !network.startsWith('eip155:')))
        return { ok: false, why: 'an EVM rail names an eip155: network and no assets' };
      if (rails.some((r) => r.network === network)) return { ok: false, why: 'rails repeats a network' };
      rails.push({ kind, network, ...(assets ? { assets } : {}) });
    }
  }
  return {
    ok: true,
    advert: {
      specVersion: ACCOUNTABILITY_SPEC_VERSION,
      concordium: { network: c['network'] as string, genesisHash: genesis, keyRegistry, agentRegistry },
      acceptNamespaces: namespaces as string[],
      mandate,
      modules,
      payee: payee.payee,
      ...(attestation !== undefined ? { attestation } : {}),
      ...(rails !== undefined ? { rails } : {}),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The agent's preflight

export interface PreflightInput {
  reader: ChainReader;
  /** What the seller advertised, already parsed. */
  advert: AccountabilityAdvert;
  /** The agent's own signing key, compressed, as 66 lowercase hex characters. */
  publicKey: string;
  /** The payment the agent is about to sign: the selected requirements, and the authorization it would make. */
  payment: MandatePayment;
  /** The registries this agent trusts. Default: the testnet registries. */
  registry?: RegistryAddresses;
  /** The modules this agent trusts to run them. Default: the set configured for the network the reader reports. */
  trustedModules?: TrustedModules;
  /** A finalized block already fetched. Default: the reader's last finalized block. */
  block?: BlockInfo;
}

export type PreflightResult =
  | {
      /** It resolved the agent against the advertised policy at a finalized block, and `verdict` is what the gate would decide. */
      ran: true;
      verdict: VerdictV2;
      block: { height: string; hash: string };
      selected: DecodedV2['selected'];
      mandate: DecodedV2['mandate'] | null;
    }
  | {
      /** It could not judge: the advertisement is for another network or other registries than this agent trusts. */
      ran: false;
      why: string;
    };

const ROLES: RegistryRole[] = ['keyRegistry', 'agentRegistry'];
const sameContract = (a: ContractId, b: ContractId): boolean =>
  a.index === b.index && a.subindex === b.subindex;

/**
 * Resolves the paying agent against the policy a seller advertised, at a finalized block, BEFORE anything is signed: is its key
 * bound under an accepted namespace, is its agent Active under the same owner, are the registries' modules trusted (when the
 * seller refuses untrusted ones), and does its owner's mandate allow this payment. It decides with the functions the gate uses
 * (`decideV2` and `applyMandate`), so the same chain state gives the same verdict.
 *
 * It cannot know what only the seller knows: a pin the seller holds for this key (`pin_mismatch`), the seller's throttling, or
 * a chain that changes between now and the payment. It says what the chain says now. If a read fails it throws, and the caller
 * decides; the gate stays the enforcement either way.
 */
export async function preflight(input: PreflightInput): Promise<PreflightResult> {
  const registry = input.registry ?? TESTNET_REGISTRY;
  const genesisHash = await input.reader.genesisHash();
  const adv = input.advert.concordium;
  if (adv.genesisHash !== genesisHash)
    return {
      ran: false,
      why: 'the seller advertises another Concordium network than the one this agent reads',
    };
  if (
    !sameContract(adv.keyRegistry, registry.keyRegistry) ||
    !sameContract(adv.agentRegistry, registry.agentRegistry)
  )
    return { ran: false, why: 'the seller advertises other registries than the ones this agent trusts' };

  const block = input.block ?? (await input.reader.finalizedBlock());
  if (!block.finalized)
    throw new ChainReadError('block_unavailable', 'the reader returned a block that is not finalized');
  const blockRef = { height: block.height, hash: block.hash };

  const trusted = input.trustedModules ??
    networkByGenesis(genesisHash)?.trustedModules ?? { keyRegistry: [], agentRegistry: [] };
  const moduleRefs = await Promise.all(
    ROLES.map((role) => input.reader.moduleRefAt(registry[role], block.hash)),
  );
  const untrusted = ROLES.flatMap((role, i) =>
    isTrustedModule(trusted, role, moduleRefs[i] as string)
      ? []
      : [{ registry: role, moduleRef: moduleRefs[i] as string }],
  );
  if (untrusted.length > 0 && input.advert.modules !== 'record')
    return {
      ran: true,
      verdict: { decision: 'refuse', reason: 'module_untrusted', detail: untrusted[0]! },
      block: blockRef,
      selected: null,
      mandate: null,
    };

  const views: NamespaceView[] = await Promise.all(
    input.advert.acceptNamespaces.map(async (namespace) => {
      const [owner, agent] = await Promise.all([
        readOwnerOfKey(input.reader, registry, input.publicKey, block.hash, namespace),
        readAgentByExternalReferenceExt(input.reader, registry, input.publicKey, block.hash, namespace),
      ]);
      return { namespace, key: owner.record, agent: agent.record };
    }),
  );
  const decision = decideV2({ views, policy: {} });
  if (
    decision.verdict.decision !== 'accept' ||
    decision.decoded.selected === null ||
    input.advert.mandate === 'off'
  )
    return {
      ran: true,
      verdict: decision.verdict,
      block: blockRef,
      selected: decision.decoded.selected,
      mandate: null,
    };

  // the owner mandate, read for the selected agent at the same block and applied by the same function the gate uses
  const selected = decision.decoded.selected;
  const metadata = await readMetadata(input.reader, registry, selected.tokenId, MANDATE_KEY, block.hash);
  const applied = applyMandate({
    verdict: decision.verdict,
    decoded: decision.decoded,
    policy: input.advert.mandate,
    valueHex: metadata.record.valueHex,
    slotUnix: Math.floor(Date.parse(block.slotTime) / 1000),
    agentOwner: selectedOwner(selected),
    payment: input.payment,
  });
  return {
    ran: true,
    verdict: applied.verdict,
    block: blockRef,
    selected,
    mandate: applied.decoded.mandate ?? null,
  };
}

export interface PreflightNativeInput {
  reader: ChainReader;
  advert: AccountabilityAdvert;
  /** The paying account: the sender of the transaction the agent is about to sign. */
  sender: string;
  /** The agent token the payment will name. */
  token: string;
  /** The payment the agent is about to sign: network, asset, recipient and atomic amount. */
  payment: MandatePayment;
  registry?: RegistryAddresses;
  trustedModules?: TrustedModules;
  block?: BlockInfo;
}

/**
 * The native rail's preflight: before signing a sponsored transaction, would the gate accept it? The agent token it will name
 * must be an Active agent, the paying account must be that agent's registered wallet, and the owner's mandate must allow the
 * payment. It decides with the same functions as the gate (`decideV2`, `applyMandate`) over the same synthetic view (the account
 * stands for the key, owned by the agent's owner), so the same chain state gives the same verdict. It cannot know the sender's
 * signature (nothing is signed yet), the seller's pin, or the seller's throttling.
 */
export async function preflightNative(input: PreflightNativeInput): Promise<PreflightResult> {
  const registry = input.registry ?? TESTNET_REGISTRY;
  const genesisHash = await input.reader.genesisHash();
  const adv = input.advert.concordium;
  if (adv.genesisHash !== genesisHash)
    return {
      ran: false,
      why: 'the seller advertises another Concordium network than the one this agent reads',
    };
  if (
    !sameContract(adv.keyRegistry, registry.keyRegistry) ||
    !sameContract(adv.agentRegistry, registry.agentRegistry)
  )
    return { ran: false, why: 'the seller advertises other registries than the ones this agent trusts' };
  const block = input.block ?? (await input.reader.finalizedBlock());
  if (!block.finalized)
    throw new ChainReadError('block_unavailable', 'the reader returned a block that is not finalized');
  const blockRef = { height: block.height, hash: block.hash };
  const trusted = input.trustedModules ??
    networkByGenesis(genesisHash)?.trustedModules ?? { keyRegistry: [], agentRegistry: [] };
  const moduleRefs = await Promise.all(
    ROLES.map((role) => input.reader.moduleRefAt(registry[role], block.hash)),
  );
  const untrusted = ROLES.flatMap((role, i) =>
    isTrustedModule(trusted, role, moduleRefs[i] as string)
      ? []
      : [{ registry: role, moduleRef: moduleRefs[i] as string }],
  );
  if (untrusted.length > 0 && input.advert.modules !== 'record')
    return {
      ran: true,
      verdict: { decision: 'refuse', reason: 'module_untrusted', detail: untrusted[0]! },
      block: blockRef,
      selected: null,
      mandate: null,
    };

  const agent = await readAgentOfExt(input.reader, registry, input.token, block.hash);
  // the same explicit native decision the gate makes: the agent, then its registered wallet at the same block
  const wallet =
    agent.record?.status === 'Active'
      ? (await readAgentWallet(input.reader, registry, agent.record.tokenId, block.hash)).record.wallet
      : undefined;
  const decision = decideNative({ agent: agent.record, wallet, sender: input.sender, policy: {} });
  const verdict: VerdictV2 = decision.verdict;
  const selected = decision.decoded.selected;
  if (verdict.decision !== 'accept' || selected === null || input.advert.mandate === 'off')
    return { ran: true, verdict, block: blockRef, selected, mandate: null };
  const metadata = await readMetadata(input.reader, registry, selected.tokenId, MANDATE_KEY, block.hash);
  const applied = applyMandate({
    verdict,
    decoded: decision.decoded,
    policy: input.advert.mandate,
    valueHex: metadata.record.valueHex,
    slotUnix: Math.floor(Date.parse(block.slotTime) / 1000),
    agentOwner: selectedOwner(selected),
    payment: input.payment,
  });
  return {
    ran: true,
    verdict: applied.verdict,
    block: blockRef,
    selected,
    mandate: applied.decoded.mandate ?? null,
  };
}
