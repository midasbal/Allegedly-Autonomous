import { tokenAddressFromBase58 } from '@concordium/web-sdk';
import { sha256Hex } from './canonical-json.js';
import type { ChainReader } from './chain/reader.js';
import { readAgentOfExt, type AgentRecordExt } from './registry.js';
import { badgeShort } from './token-address.js';
import type { RegistryAddresses } from './types.js';

// An agent card is a JSON document that a registered agent publishes at its on-chain `agent_uri`, and whose SHA-256 the
// owner pins on chain as `metadata_hash`. This file reads and checks one. It is EVIDENCE ABOUT A CARD, made by an off-chain
// fetch at some moment, so it is not reproducible from the chain the way a receipt is, and nothing here is ever an input to
// a payment verdict. The convention is Concordium's (docs.concordium.com, "Agent Card" and "Verified by Concordium badge").

/** The A2A extension URI under which the badge sits in `capabilities.extensions`. Its normative definition is Concordium's. */
export const BADGE_EXTENSION_URI = 'https://docs.concordium.com/a2a-extensions/concordium-badge/v1';

/** Limits on the served card and the fetch. The fetcher enforces them; they are stated here so every caller sees the same ones. */
export const CARD_LIMITS = {
  maxBytes: 300 * 1024,
  timeoutMs: 5000,
  maxRedirects: 2,
} as const;

/** What the card says it is, as far as a verifier can tell. Never "identity verified". */
export const CARD_NOTICE =
  'Off-chain evidence from one fetch, not reproducible from the chain and never an input to a payment verdict. ' +
  'A valid badge says the agent is registered and Active, that the card served now is the card whose hash the owner pinned on chain, ' +
  'and that the card names this token. It does not say that anyone has been identity-verified, and it says nothing about the agent.';

// ---------------------------------------------------------------------------------------------------------------------
// The badge string

/** The short badge: the Base58Check CIS-2 token address of the agent's CIS-8004 NFT, from the registry and the token id. */
export { badgeShort };

/** The CAIP-2 chain id of a Concordium network: `ccd:` and the first 32 hex characters of its genesis hash. */
export const ccdChainId = (genesisHash: string): string => `ccd:${genesisHash.slice(0, 32)}`;

/** The canonical badge, a CAIP-19 asset id: `ccd:<32 hex>/cis-2:<short>`. */
export const badgeCaip19 = (genesisHash: string, short: string): string =>
  `${ccdChainId(genesisHash)}/cis-2:${short}`;

/** A CAIP-10 contract address as the extension writes it: `ccd:<32 hex>:<index>.<subindex>`. */
export const contractCaip10 = (genesisHash: string, contract: { index: string; subindex: string }): string =>
  `${ccdChainId(genesisHash)}:${contract.index}.${contract.subindex}`;

export type TokenAddressParse =
  | {
      ok: true;
      chain: string | null;
      contract: { index: string; subindex: string };
      tokenId: string;
      short: string;
    }
  | { ok: false; why: string };

/** Which token a `tokenAddress` in a card names, or why it names none. Both the CAIP-19 form and the short form are accepted. */
export function parseTokenAddress(text: string): TokenAddressParse {
  let chain: string | null = null;
  let short = text;
  const caip = /^(ccd:[0-9a-f]{32})\/cis-2:([1-9A-HJ-NP-Za-km-z]{1,64})$/.exec(text);
  if (caip !== null) {
    chain = caip[1]!;
    short = caip[2]!;
  } else if (!/^[1-9A-HJ-NP-Za-km-z]{1,64}$/.test(text))
    return { ok: false, why: 'not a CAIP-19 token address or a Base58 token address' };
  try {
    const parsed = tokenAddressFromBase58(short);
    return {
      ok: true,
      chain,
      contract: { index: parsed.contract.index.toString(), subindex: parsed.contract.subindex.toString() },
      tokenId: String(parsed.id).toLowerCase(),
      short,
    };
  } catch {
    return { ok: false, why: 'the Base58 string is not a token address' };
  }
}

/**
 * The token id a person or a tool names an agent by, for one network: the 16 hex characters of the token id itself, the badge (the
 * Base58 token address) or its canonical CAIP-19 form. A badge is refused when it is for another registry or another network.
 */
export function tokenFromText(
  text: string,
  network: {
    name: string;
    genesisHash: string;
    registry: { agentRegistry: { index: string; subindex: string } };
  },
): { ok: true; token: string } | { ok: false; why: string } {
  if (/^[0-9a-f]{16}$/.test(text)) return { ok: true, token: text };
  const named = parseTokenAddress(text);
  if (!named.ok)
    return {
      ok: false,
      why: 'the token must be 16 hex characters, a Base58 badge or a CAIP-19 token address',
    };
  const registry = network.registry.agentRegistry;
  if (
    named.contract.index !== String(registry.index) ||
    named.contract.subindex !== String(registry.subindex)
  )
    return {
      ok: false,
      why: `that badge is for another registry than the ${network.name} agent registry ${registry.index},${registry.subindex}`,
    };
  if (named.chain !== null && named.chain !== ccdChainId(network.genesisHash))
    return { ok: false, why: `that badge is for another network than ${network.name}` };
  return { ok: true, token: named.tokenId };
}

// ---------------------------------------------------------------------------------------------------------------------
// Parsing a served card, strictly, as untrusted input

export interface CardService {
  name: string;
  endpoint: string;
  version: string | null;
}
export interface CardRegistration {
  agentId: number | string;
  agentRegistry: string;
}
export interface CardBadge {
  /** `extension` is the form the specification defines. `legacy` is the older top-level `concordium` object. */
  form: 'extension' | 'legacy';
  /** The `tokenAddress` exactly as the card writes it. */
  tokenAddress: string | null;
  /** The owner account the extension names (CAIP-10 text), if any. */
  ownerAccount: string | null;
  /** The CIS-8004 contract the extension names (CAIP-10 text), if any. */
  cis8004: string | null;
}
export interface CardFields {
  name: string | null;
  description: string | null;
  version: string | null;
  x402Support: boolean | null;
  active: boolean | null;
  /** The A2A and other service endpoints, as the card writes them. Never fetched. */
  services: CardService[];
  /** The A2A interface URLs, as the card writes them. Never fetched. */
  interfaces: string[];
  skills: { id: string; name: string | null }[];
  registrations: CardRegistration[];
  badge: CardBadge | null;
}

export type CardParse = { ok: true; fields: CardFields; issues: string[] } | { ok: false; why: string };

const MAX_DEPTH = 12;
const LIMIT = {
  name: 128,
  description: 2048,
  short: 256,
  url: 2048,
  services: 32,
  skills: 64,
  extensions: 32,
  registrations: 16,
  interfaces: 16,
} as const;

/**
 * Code points that never belong in a name or a URL a person may be shown: the C0 and C1 controls, the soft hyphen, the
 * Arabic letter mark, the Mongolian vowel separator, the zero width and directional marks, the line and paragraph
 * separators with the bidirectional embeddings and overrides, the invisible operators, the byte order mark and the
 * interlinear annotation marks. Written as numbers on purpose: this list has to survive any editor.
 */
const UNSAFE_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x061c, 0x061c],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
];
const hasUnsafeCharacter = (text: string): boolean => {
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (UNSAFE_RANGES.some(([from, to]) => code >= from && code <= to)) return true;
  }
  return false;
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function depthOf(value: unknown, depth = 0): number {
  if (depth > MAX_DEPTH) return depth;
  if (Array.isArray(value)) return value.reduce<number>((d, v) => Math.max(d, depthOf(v, depth + 1)), depth);
  if (isObject(value))
    return Object.values(value).reduce<number>((d, v) => Math.max(d, depthOf(v, depth + 1)), depth);
  return depth;
}

/**
 * Parses the bytes a card host served. The card is untrusted: it may be any JSON, any size within the cap, with any text in
 * its strings. Only the fields below are read, each is type-checked and length-capped, a string with control, invisible or
 * bidirectional characters is dropped, and what does not fit is reported in `issues` instead of being repaired. Nothing in
 * the card is ever fetched, executed or trusted. It never throws.
 */
export function parseAgentCard(bytes: Uint8Array): CardParse {
  if (bytes.length > CARD_LIMITS.maxBytes)
    return { ok: false, why: `the card is larger than ${CARD_LIMITS.maxBytes} bytes` };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, why: 'the card is not valid UTF-8' };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, why: 'the card is not valid JSON' };
  }
  if (!isObject(doc)) return { ok: false, why: 'the card is not a JSON object' };
  if (depthOf(doc) > MAX_DEPTH)
    return { ok: false, why: `the card is nested deeper than ${MAX_DEPTH} levels` };

  const issues: string[] = [];
  const str = (value: unknown, field: string, max: number): string | null => {
    if (value === undefined) return null;
    if (typeof value !== 'string') return (void issues.push(`${field} is not a string`), null);
    if (value.length > max) return (void issues.push(`${field} is longer than ${max} characters`), null);
    if (hasUnsafeCharacter(value))
      return (void issues.push(`${field} has control or invisible characters`), null);
    return value;
  };
  const bool = (value: unknown, field: string): boolean | null => {
    if (value === undefined) return null;
    if (typeof value !== 'boolean') return (void issues.push(`${field} is not a boolean`), null);
    return value;
  };
  const list = (value: unknown, field: string, max: number): unknown[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return (void issues.push(`${field} is not an array`), []);
    if (value.length > max) {
      issues.push(`${field} has more than ${max} entries: the rest were ignored`);
      return value.slice(0, max);
    }
    return value;
  };

  const services: CardService[] = [];
  for (const [i, s] of list(doc['services'], 'services', LIMIT.services).entries()) {
    if (!isObject(s)) {
      issues.push(`services[${i}] is not an object`);
      continue;
    }
    const name = str(s['name'], `services[${i}].name`, LIMIT.short);
    const endpoint = str(s['endpoint'], `services[${i}].endpoint`, LIMIT.url);
    if (name !== null && endpoint !== null)
      services.push({ name, endpoint, version: str(s['version'], `services[${i}].version`, LIMIT.short) });
  }
  const interfaces: string[] = [];
  for (const [i, s] of list(doc['supportedInterfaces'], 'supportedInterfaces', LIMIT.interfaces).entries()) {
    const url = isObject(s) ? str(s['url'], `supportedInterfaces[${i}].url`, LIMIT.url) : null;
    if (url !== null) interfaces.push(url);
  }
  const skills: CardFields['skills'] = [];
  for (const [i, s] of list(doc['skills'], 'skills', LIMIT.skills).entries()) {
    if (!isObject(s)) continue;
    const id = str(s['id'], `skills[${i}].id`, LIMIT.short);
    if (id !== null) skills.push({ id, name: str(s['name'], `skills[${i}].name`, LIMIT.short) });
  }
  const registrations: CardRegistration[] = [];
  for (const [i, r] of list(doc['registrations'], 'registrations', LIMIT.registrations).entries()) {
    if (!isObject(r)) {
      issues.push(`registrations[${i}] is not an object`);
      continue;
    }
    const registry = str(r['agentRegistry'], `registrations[${i}].agentRegistry`, LIMIT.short);
    const id = r['agentId'];
    const idOk =
      (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0) ||
      (typeof id === 'string' && /^[0-9]{1,20}$/.test(id));
    if (registry !== null && idOk)
      registrations.push({ agentId: id as number | string, agentRegistry: registry });
    else issues.push(`registrations[${i}] needs a numeric agentId and a string agentRegistry`);
  }

  // the badge: the extension form first, then the legacy top-level object
  let badge: CardBadge | null = null;
  const capabilities = doc['capabilities'];
  if (capabilities !== undefined && !isObject(capabilities)) issues.push('capabilities is not an object');
  const extensions = isObject(capabilities)
    ? list(capabilities['extensions'], 'capabilities.extensions', LIMIT.extensions)
    : [];
  const badges = extensions.filter(
    (e): e is Record<string, unknown> => isObject(e) && e['uri'] === BADGE_EXTENSION_URI,
  );
  if (badges.length > 1)
    issues.push('the badge extension is declared more than once: only the first is read');
  const found = badges[0];
  if (found !== undefined) {
    const params = isObject(found['params']) ? found['params'] : null;
    if (params === null) issues.push('the badge extension has no params object');
    const owner = params !== null && isObject(params['owner']) ? params['owner'] : null;
    const contracts = params !== null && isObject(params['contracts']) ? params['contracts'] : null;
    badge = {
      form: 'extension',
      tokenAddress: params === null ? null : str(params['tokenAddress'], 'badge tokenAddress', LIMIT.short),
      ownerAccount: owner === null ? null : str(owner['account'], 'badge owner.account', LIMIT.short),
      cis8004: contracts === null ? null : str(contracts['cis8004'], 'badge contracts.cis8004', LIMIT.short),
    };
  } else if (isObject(doc['concordium'])) {
    const legacy = doc['concordium'];
    badge = {
      form: 'legacy',
      tokenAddress: str(
        legacy['tokenAddress'] ?? legacy['token_address'],
        'concordium tokenAddress',
        LIMIT.short,
      ),
      ownerAccount: null,
      cis8004: null,
    };
  }

  return {
    ok: true,
    issues,
    fields: {
      name: str(doc['name'], 'name', LIMIT.name),
      description: str(doc['description'], 'description', LIMIT.description),
      version: str(doc['version'], 'version', LIMIT.short),
      x402Support: bool(doc['x402Support'], 'x402Support'),
      active: bool(doc['active'], 'active'),
      services,
      interfaces,
      skills,
      registrations,
      badge,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The badge result

export interface BadgeResult {
  /** Active, the served hash matches the pinned one, and the card's extension names this token. Never "identity verified". */
  valid: boolean;
  active: boolean;
  /** SHA-256 of the served bytes against the on-chain metadata_hash: true, false, or null when either side is absent. */
  hashMatch: boolean | null;
  /** The card has the badge (extension form, or the legacy form) and it names this token on this network. */
  namesThisToken: boolean;
  form: 'extension' | 'legacy' | null;
  /** What is wrong, in plain words. Empty when valid. */
  issues: string[];
}

/** Decides the badge. A pure function of the chain record, the served bytes' hash and the parsed card. */
export function decideBadge(input: {
  record: Pick<AgentRecordExt, 'status'>;
  match: boolean | null;
  card: CardFields | null;
  expectedShort: string;
  expectedChain: string;
}): BadgeResult {
  const issues: string[] = [];
  const active = input.record.status === 'Active';
  if (!active) issues.push('the agent is not Active');
  if (input.match === null)
    issues.push(
      'there is no card to compare: the agent has no agent_uri or no metadata_hash, or the card could not be fetched',
    );
  else if (!input.match) issues.push('the served card does not hash to the on-chain metadata_hash');
  let namesThisToken = false;
  const badge = input.card?.badge ?? null;
  if (input.card === null) issues.push('the card could not be read');
  else if (badge === null) issues.push('the card has no Concordium badge extension');
  else if (badge.tokenAddress === null) issues.push('the badge does not name a token address');
  else {
    const named = parseTokenAddress(badge.tokenAddress);
    if (!named.ok) issues.push(`the badge token address is not valid: ${named.why}`);
    else if (named.short !== input.expectedShort) issues.push('the badge names another token than this one');
    else if (named.chain !== null && named.chain !== input.expectedChain)
      issues.push('the badge names this token on another network');
    else namesThisToken = true;
    if (badge.form === 'legacy')
      issues.push('the badge is in the legacy top-level form, not the extension form');
  }
  return {
    valid: active && input.match === true && namesThisToken,
    active,
    hashMatch: input.match,
    namesThisToken,
    form: badge?.form ?? null,
    issues,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The evidence record

export const CARD_FETCH_ERRORS = [
  'bad_url',
  'not_https',
  'blocked_address',
  'dns_failed',
  'too_many_redirects',
  'too_large',
  'timeout',
  'http_status',
  'compressed',
  'network',
] as const;
export type CardFetchError = (typeof CARD_FETCH_ERRORS)[number];

/** What a fetch of the card gave. The bytes are the raw body as served, with no decoding of any kind. */
export type FetchedCard =
  | { ok: true; bytes: Uint8Array; finalUrl: string; redirects: number }
  | { ok: false; error: CardFetchError; detail: string };

/** How a card is fetched: with every limit and every address check of the Node fetcher, or a substitute in a test. */
export type CardFetcher = (url: string) => Promise<FetchedCard>;

export interface CardEvidence {
  kind: 'agent-card-evidence';
  /** Always false: a fetch is off chain, so this record cannot be replayed from the chain. */
  reproducible: false;
  notice: string;
  token: string;
  /** The badge string of the token: short Base58 and the canonical CAIP-19 form. */
  badgeString: { short: string; caip19: string };
  block: { height: string; hash: string };
  agentStatus: string | null;
  agentUri: string | null;
  /** The on-chain hash, lowercase hex, or null. */
  metadataHash: string | null;
  fetchedAtUnix: number;
  /** SHA-256 of the raw served bytes, or null when nothing was fetched. */
  servedSha256: string | null;
  match: boolean | null;
  badge: BadgeResult;
  fetch: {
    ok: boolean;
    error?: CardFetchError;
    detail?: string;
    bytes?: number;
    redirects?: number;
    finalUrl?: string;
  };
  /** The fields read from the card, or null when it could not be read. Untrusted text. */
  card: CardFields | null;
  cardIssues: string[];
}

/**
 * Checks the agent card of a token. It reads `agentOf` at a pinned finalized block, fetches `agent_uri` with the fetcher it
 * is given (the Node fetcher has every limit), hashes the raw served bytes and compares them with the on-chain
 * `metadata_hash`, parses the card as untrusted input and decides the badge. It is off the payment path: the result is
 * evidence about the card, labelled as not reproducible, and no receipt or verdict takes it as input.
 */
export async function checkAgentCard(input: {
  reader: ChainReader;
  registry: RegistryAddresses;
  genesisHash: string;
  /** The token id, 16 lowercase hex characters. */
  token: string;
  /** The finalized block to read at. Default: the reader's last finalized block. */
  blockHash?: string;
  fetchCard: CardFetcher;
  nowUnix?: number;
}): Promise<CardEvidence> {
  const block =
    input.blockHash === undefined
      ? await input.reader.finalizedBlock()
      : await input.reader.blockInfo(input.blockHash);
  if (!block.finalized) throw new Error('a card is checked against a finalized block');
  const short = badgeShort(input.registry, input.token);
  const { record } = await readAgentOfExt(input.reader, input.registry, input.token, block.hash);
  const fetchedAtUnix = input.nowUnix ?? Math.floor(Date.now() / 1000);
  const base = {
    kind: 'agent-card-evidence' as const,
    reproducible: false as const,
    notice: CARD_NOTICE,
    token: input.token,
    badgeString: { short, caip19: badgeCaip19(input.genesisHash, short) },
    block: { height: block.height, hash: block.hash },
    fetchedAtUnix,
  };
  if (record === null)
    return {
      ...base,
      agentStatus: null,
      agentUri: null,
      metadataHash: null,
      servedSha256: null,
      match: null,
      badge: {
        valid: false,
        active: false,
        hashMatch: null,
        namesThisToken: false,
        form: null,
        issues: ['no agent exists for this token'],
      },
      fetch: { ok: false, detail: 'no agent' },
      card: null,
      cardIssues: [],
    };

  let servedSha256: string | null = null;
  let card: CardFields | null = null;
  let cardIssues: string[] = [];
  let fetch: CardEvidence['fetch'] = { ok: false, detail: 'the agent has no agent_uri' };
  if (record.agentUri !== null) {
    const got = await input.fetchCard(record.agentUri);
    if (got.ok) {
      servedSha256 = sha256Hex(got.bytes);
      fetch = { ok: true, bytes: got.bytes.length, redirects: got.redirects, finalUrl: got.finalUrl };
      const parsed = parseAgentCard(got.bytes);
      if (parsed.ok) {
        card = parsed.fields;
        cardIssues = parsed.issues;
      } else cardIssues = [parsed.why];
    } else fetch = { ok: false, error: got.error, detail: got.detail };
  }
  const match =
    servedSha256 === null || record.metadataHash === null ? null : servedSha256 === record.metadataHash;
  return {
    ...base,
    agentStatus: record.status,
    agentUri: record.agentUri,
    metadataHash: record.metadataHash,
    servedSha256,
    match,
    badge: decideBadge({
      record,
      match,
      card,
      expectedShort: short,
      expectedChain: ccdChainId(input.genesisHash),
    }),
    fetch,
    card,
    cardIssues,
  };
}
