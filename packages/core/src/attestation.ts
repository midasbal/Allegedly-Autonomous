import { canonicalBytes, sha256Hex } from './canonical-json.js';
import type { DecodedV2, VerdictV2 } from './types-v2.js';

// Owner attribute attestations. An owner proves facts about their own Concordium identity (their age, that their ID document
// has not expired, the country they live in) with a verifiable presentation, and anchors the presentation's hash on the agent
// token. A seller that asks for it checks, at the block it pinned for the payment, that the presentation is the one the owner
// anchored, that the proof holds, that it is about the agent's owner, that it is fresh, and that each required statement holds.
//
// What this proves, and what it does not:
//   - It proves that someone who holds a credential on the owner's account proved the statements, and that the owner's account
//     wrote the presentation's hash on the agent token (only the owner can write that key).
//   - It does NOT prove a verified human. The identity behind a testnet credential is self-asserted. On mainnet the identity
//     provider vouches for the attributes, and that is the only place the statements get their weight.
//   - It does not rely on the presentation's weak-linking proof, which no SDK call produces and which is empty in practice, so
//     it proves nothing about control of the account. The anchor is what ties the presentation to the account.
//
// This file is pure: no node, no SDK, no clock. It holds the grammar, the arithmetic and the decision. Reading the chain and
// verifying the proof are in attestation-sdk.ts, and they supply the facts this file judges.

/** The metadata key on the agent token under which the owner anchors the presentation's hash. */
export const ATTESTATION_KEY = 'aa/attestation';
/** The domain separator of the nonce. */
export const ATTESTATION_NONCE_DOMAIN = 'allegedly-autonomous/owner-attestation/v1';
export const ATTESTATION_CONNECTION_ID = 'allegedly-autonomous';
export const ATTESTATION_CONTEXT_STRING = 'allegedly-autonomous owner attestation';
/** The most canonical bytes a presentation may have. A real one with three statements is about 6.6 KB. */
export const MAX_PRESENTATION_BYTES = 32_768;
/** The most seconds a requirement may allow between the context block and the pinned block: 30 days. */
export const MAX_ATTESTATION_AGE_SECONDS = 2_592_000;

export type AttestationMode = 'off' | 'record' | 'require';
export const ATTESTATION_MODES: readonly AttestationMode[] = ['off', 'record', 'require'];

// ---------------------------------------------------------------------------------------------------------------------
// The requirement: which statements, and how old the context block may be

export type StatementRequirement =
  /** The owner is at least `years` old on the date of the pinned block (the dob attribute). */
  | { type: 'minAge'; years: number }
  /** The ID document has not expired on the date of the pinned block (the idDocExpiresAt attribute). */
  | { type: 'idNotExpired' }
  /** The country of residence is one of these (the countryOfResidence attribute). Two-letter ISO 3166 codes. */
  | { type: 'countryIn'; countries: string[] };

export interface AttestationRequirement {
  /** The most seconds between the context block's slot time and the pinned block's. */
  maxAgeSeconds: number;
  statements: StatementRequirement[];
}

export type RequirementParse = { ok: true; requirement: AttestationRequirement } | { ok: false; why: string };
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const COUNTRY = /^[A-Z]{2}$/;

/** A statement requirement as a receipt holds it: every number is a decimal string, as every number in a receipt is. */
export type WireStatementRequirement =
  { type: 'minAge'; years: string } | { type: 'idNotExpired' } | { type: 'countryIn'; countries: string[] };

/**
 * The requirement as a receipt records it (policy.attestationRequirement). The configuration file and the advertisement
 * hold integers, which are not hashed into anything. A receipt body is hashed, and it holds no JSON number at all, so
 * the same requirement is written there with its two numbers as decimal strings.
 */
export interface WireAttestationRequirement {
  maxAgeSeconds: string;
  statements: WireStatementRequirement[];
}

export function toWireRequirement(r: AttestationRequirement): WireAttestationRequirement {
  return {
    maxAgeSeconds: String(r.maxAgeSeconds),
    statements: r.statements.map((s) =>
      s.type === 'minAge' ? { type: 'minAge', years: String(s.years) } : s,
    ),
  };
}

const DECIMAL = /^(0|[1-9][0-9]{0,9})$/;

/** Reads the receipt form back into numbers, strictly: a number that is not a decimal string refuses. */
export function fromWireRequirement(value: unknown): RequirementParse {
  if (!isObject(value)) return { ok: false, why: 'the requirement is not an object' };
  const max = value['maxAgeSeconds'];
  const list = value['statements'];
  if (typeof max !== 'string' || !DECIMAL.test(max))
    return { ok: false, why: 'maxAgeSeconds is not a decimal string' };
  if (!Array.isArray(list)) return { ok: false, why: 'statements is not a list' };
  const numeric: unknown[] = [];
  for (const s of list) {
    if (isObject(s) && s['type'] === 'minAge') {
      if (typeof s['years'] !== 'string' || !DECIMAL.test(s['years']))
        return { ok: false, why: 'years is not a decimal string' };
      numeric.push({ ...s, years: Number(s['years']) });
    } else numeric.push(s);
  }
  return parseAttestationRequirement({ ...value, maxAgeSeconds: Number(max), statements: numeric });
}

/** Reads a requirement strictly: only the known fields, each checked, one statement of each type. It never throws. */
export function parseAttestationRequirement(value: unknown): RequirementParse {
  const bad = (why: string): RequirementParse => ({ ok: false, why });
  if (!isObject(value)) return bad('the requirement is not an object');
  for (const key of Object.keys(value))
    if (key !== 'maxAgeSeconds' && key !== 'statements')
      return bad(`the requirement has an unknown field ${key.slice(0, 40)}`);
  const max = value['maxAgeSeconds'];
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > MAX_ATTESTATION_AGE_SECONDS)
    return bad(`maxAgeSeconds is not a whole number of seconds from 1 to ${MAX_ATTESTATION_AGE_SECONDS}`);
  const list = value['statements'];
  if (!Array.isArray(list) || list.length < 1 || list.length > 3)
    return bad('statements is not a list of 1 to 3');
  const out: StatementRequirement[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!isObject(item) || typeof item['type'] !== 'string')
      return bad('a statement is not an object with a type');
    const type = item['type'];
    if (seen.has(type)) return bad(`the statement ${type.slice(0, 20)} is given twice`);
    seen.add(type);
    const allowedKeys =
      type === 'minAge' ? ['type', 'years'] : type === 'countryIn' ? ['type', 'countries'] : ['type'];
    for (const key of Object.keys(item))
      if (!allowedKeys.includes(key))
        return bad(`the statement ${type.slice(0, 20)} has an unknown field ${key.slice(0, 40)}`);
    if (type === 'minAge') {
      const years = item['years'];
      if (typeof years !== 'number' || !Number.isInteger(years) || years < 1 || years > 150)
        return bad('minAge needs years, a whole number from 1 to 150');
      out.push({ type, years });
    } else if (type === 'idNotExpired') {
      out.push({ type });
    } else if (type === 'countryIn') {
      const countries = item['countries'];
      if (
        !Array.isArray(countries) ||
        countries.length < 1 ||
        countries.length > 32 ||
        !countries.every((c) => typeof c === 'string' && COUNTRY.test(c)) ||
        new Set(countries).size !== countries.length
      )
        return bad('countryIn needs countries, 1 to 32 distinct two-letter upper-case codes');
      out.push({ type, countries: [...(countries as string[])] });
    } else {
      return bad(`the statement type ${type.slice(0, 20)} is not one this version knows`);
    }
  }
  return { ok: true, requirement: { maxAgeSeconds: max, statements: out } };
}

// ---------------------------------------------------------------------------------------------------------------------
// The anchor, the canonical bytes and the nonce

const ANCHOR = /^v=1;sha256=([0-9a-f]{64})$/;

/** The value the owner writes at aa/attestation: `v=1;sha256=<64 hex>`. 75 bytes, inside the registry's character rules. */
export const formatAnchor = (presentationSha256: string): string => `v=1;sha256=${presentationSha256}`;

/** The hash an anchor holds, or null when the text is not exactly the grammar. */
export function parseAnchor(text: string): string | null {
  const match = ANCHOR.exec(text);
  return match === null ? null : (match[1] as string);
}

/**
 * The anchor text stored at aa/attestation, from the bytes getMetadata returned (lowercase hex). No entry, or the empty
 * value that clears one, is no anchor (null). Bytes that are not UTF-8 are an anchor that cannot match, so they come back as
 * text that is not the grammar.
 */
export function anchorText(valueHex: string | null): string | null {
  if (valueHex === null || valueHex === '') return null;
  const bytes = new Uint8Array(valueHex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(valueHex.slice(i * 2, i * 2 + 2), 16);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return '�';
  }
}

/**
 * The canonical bytes of a presentation: the RFC 8785 serialization of its JSON form. The anchor holds their SHA-256. A
 * presentation is carried as JSON, so these bytes do not depend on how the file was written (key order, spacing).
 */
export const presentationCanonicalBytes = (presentation: unknown): Uint8Array => canonicalBytes(presentation);

export const presentationSha256 = (presentation: unknown): string =>
  sha256Hex(presentationCanonicalBytes(presentation));

/**
 * The nonce a presentation for this agent and owner must carry: SHA-256 of the domain, the agent token's address (Base58Check
 * CIS-2 address) and the owner's account address, as 64 lowercase hex characters. The same text is the presentation's
 * resource id's companion: the resource id is the token address itself.
 */
export const attestationNonce = (tokenAddress: string, ownerAccount: string): string =>
  sha256Hex(`${ATTESTATION_NONCE_DOMAIN}|${tokenAddress}|${ownerAccount}`);

// ---------------------------------------------------------------------------------------------------------------------
// Dates. The statements are about calendar dates, and the date is the pinned block's, never the local clock's.

const YMD = /^[0-9]{8}$/;
const DAY_MS = 86_400_000;

/** The calendar date, as YYYYMMDD, of a unix time in seconds, in UTC. */
export function ymdOfUnix(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** Whole days since 1970-01-01 for a YYYYMMDD, or null when it is not a real date. */
export function dayNumber(ymd: string): number | null {
  if (!YMD.test(ymd)) return null;
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(4, 6));
  const d = Number(ymd.slice(6, 8));
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
  return t / DAY_MS;
}

/**
 * The latest date of birth, as YYYYMMDD, of a person who is at least `years` old on `ymd`. A birthday on 29 February counts
 * on 28 February in a year that has none, so the cut-off day is clamped to the last day of the month.
 */
export function latestBirthForAge(ymd: string, years: number): string | null {
  if (dayNumber(ymd) === null) return null;
  const y = Number(ymd.slice(0, 4)) - years;
  if (y < 0) return null;
  const m = ymd.slice(4, 6);
  let d = Number(ymd.slice(6, 8));
  const lastDay = new Date(Date.UTC(y, Number(m), 0)).getUTCDate();
  if (d > lastDay) d = lastDay;
  return `${String(y).padStart(4, '0')}${m}${String(d).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// What a presentation proves, as the proof reports it (never as the JSON claims it)

export interface RangeStatement {
  type: 'AttributeInRange';
  attributeTag: string;
  /** Inclusive. */
  lower: string;
  /** Exclusive. */
  upper: string;
}
export interface SetStatement {
  type: 'AttributeInSet';
  attributeTag: string;
  set: string[];
}
export interface OtherStatement {
  type: string;
  attributeTag: string;
}
export type PresentedStatement = RangeStatement | SetStatement | OtherStatement;

/** Reduces a statement the proof verified to the plain form a receipt records. Never throws. */
export function normalizeStatement(raw: unknown): PresentedStatement {
  const r = isObject(raw) ? raw : {};
  const type = typeof r['type'] === 'string' ? r['type'] : 'unknown';
  const attributeTag = typeof r['attributeTag'] === 'string' ? r['attributeTag'] : 'unknown';
  if (type === 'AttributeInRange')
    return { type, attributeTag, lower: String(r['lower'] ?? ''), upper: String(r['upper'] ?? '') };
  if (type === 'AttributeInSet' && Array.isArray(r['set']))
    return { type, attributeTag, set: (r['set'] as unknown[]).map((v) => String(v)) };
  return { type, attributeTag };
}

export type CredentialStatusName = 'Active' | 'NotActivated' | 'Expired';

/** Why a proof was not verified. Fixed codes, never the text of an error from the SDK, so a replay reproduces them. */
export type ProofFailure =
  | 'unparseable'
  | 'reads_unavailable'
  | 'network'
  | 'credential_count'
  | 'credential_not_found'
  | 'verification_failed';

/** What reading and verifying the presentation produced, at the pinned block. */
export interface ProofFacts {
  verified: boolean;
  why?: ProofFailure;
  /** From the verified proof, not from the JSON beside it. Null when the proof did not verify. */
  credId: string | null;
  /** The account the credential belongs to, from the node at the pinned block. */
  account: string | null;
  /** From the SDK, computed against the pinned block's slot time. */
  status: CredentialStatusName | null;
  nonce: string | null;
  resourceId: string | null;
  contextBlockHash: string | null;
  statements: PresentedStatement[];
}

/** What the node said about the block the presentation names as its context. */
export interface ContextBlockFacts {
  hash: string;
  found: boolean;
  finalized: boolean;
  slotTime: string | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The checks

export type CheckResult = 'pass' | 'fail' | 'skip';
export interface AttestationCheck {
  /** hash, proof, status, owner, nonce, context, freshness, or statement:<type>. */
  name: string;
  result: CheckResult;
  /** A fixed short code. Present on a failure or a skip. */
  detail?: string;
}

export type AttestationStatus = 'absent' | 'valid' | 'invalid';

/** What a receipt records about the attestation at the pinned block. */
export interface AttestationDecoded {
  status: AttestationStatus;
  /** SHA-256 of the presentation's canonical bytes, or null when the payment carried none (or it could not be hashed). */
  presentationSha256: string | null;
  /** The statements the verified proof covers. Empty unless the proof verified. */
  statements: PresentedStatement[];
  credential: { credId: string; account: string | null; status: CredentialStatusName | null } | null;
  /** The context block as the node reported it. Null unless it was looked up. */
  /** `ageSeconds` is a decimal string: a receipt holds no JSON number. */
  contextBlock: { hash: string; slotTime: string | null; ageSeconds: string | null } | null;
  checks: AttestationCheck[];
}

/** The detail a refusal for an invalid attestation names: the first check that failed. */
export type AttestationFailure =
  | 'hash'
  | 'proof'
  | 'status'
  | 'owner'
  | 'nonce'
  | 'context'
  | 'freshness'
  | 'statement:minAge'
  | 'statement:idNotExpired'
  | 'statement:countryIn';

export const ATTESTATION_FAILURES: readonly AttestationFailure[] = [
  'hash',
  'proof',
  'status',
  'owner',
  'nonce',
  'context',
  'freshness',
  'statement:minAge',
  'statement:idNotExpired',
  'statement:countryIn',
];

/** Whether the proof's statements hold the requirement, at the date of the pinned block. Returns a fixed failure code. */
export function checkStatement(
  requirement: StatementRequirement,
  statements: readonly PresentedStatement[],
  pinnedYmd: string,
): { ok: true } | { ok: false; detail: string } {
  if (requirement.type === 'minAge') {
    const cutoff = latestBirthForAge(pinnedYmd, requirement.years);
    const cutoffDay = cutoff === null ? null : dayNumber(cutoff);
    const dobs = statements.filter(
      (s): s is RangeStatement => s.type === 'AttributeInRange' && s.attributeTag === 'dob',
    );
    if (dobs.length === 0) return { ok: false, detail: 'missing' };
    // dob < upper, so the latest possible date of birth is the day before `upper`: it must not be after the cut-off
    const holds = dobs.some((s) => {
      const upperDay = dayNumber(s.upper);
      return upperDay !== null && cutoffDay !== null && upperDay - 1 <= cutoffDay;
    });
    return holds ? { ok: true } : { ok: false, detail: 'bound' };
  }
  if (requirement.type === 'idNotExpired') {
    const docs = statements.filter(
      (s): s is RangeStatement => s.type === 'AttributeInRange' && s.attributeTag === 'idDocExpiresAt',
    );
    if (docs.length === 0) return { ok: false, detail: 'missing' };
    // expiry >= lower: the document is not expired on the pinned date only if the lower bound is that date or later
    const holds = docs.some((s) => dayNumber(s.lower) !== null && s.lower >= pinnedYmd);
    return holds ? { ok: true } : { ok: false, detail: 'bound' };
  }
  const sets = statements.filter(
    (s): s is SetStatement => s.type === 'AttributeInSet' && s.attributeTag === 'countryOfResidence',
  );
  if (sets.length === 0) return { ok: false, detail: 'missing' };
  const allowed = new Set(requirement.countries);
  // the proof says the value is one of the set, so every member of the set must be allowed
  const holds = sets.some((s) => s.set.length > 0 && s.set.every((c) => allowed.has(c)));
  return holds ? { ok: true } : { ok: false, detail: 'bound' };
}

export interface AttestationInput {
  requirement: AttestationRequirement;
  /** The presentation as the payment carried it, or null when it carried none. */
  presentation: unknown | null;
  /** The text stored at aa/attestation on the selected agent at the pinned block, or null when there is none. */
  anchor: string | null;
  expected: { nonce: string; resourceId: string; owner: string };
  /** The pinned block's slot time, ISO 8601. */
  pinnedSlotTime: string;
  /** What reading the chain and verifying the proof produced. Null when it was not attempted because the hash did not match. */
  proof: ProofFacts | null;
  contextBlock: ContextBlockFacts | null;
}

const skipNotProven = 'proof_not_verified';

/**
 * Every detail an attestation check can carry (AttestationCheck.detail): fixed short codes, never text. The list is read off the
 * checks below and is the one source for anything that must know them (the MCP server returns exactly these as plain values, and a
 * test fails if a real receipt holds a code that is not here).
 */
export const ATTESTATION_CHECK_DETAILS = [
  // hash
  'too_large',
  'not_canonical',
  'anchor_absent',
  'anchor_malformed',
  'mismatch',
  'hash_failed',
  // proof (the reasons the proof was not verified, and the skip that follows)
  'unparseable',
  'reads_unavailable',
  'network',
  'credential_count',
  'credential_not_found',
  'verification_failed',
  'proof_not_verified',
  // status (the credential's status, lower case, when it is not Active)
  'unknown',
  'notactivated',
  'expired',
  // owner
  'no_account',
  'other_account',
  // nonce
  'nonce',
  'resource',
  // context and freshness
  'not_looked_up',
  'hash_mismatch',
  'unknown_block',
  'not_finalized',
  'after_pinned',
  'context_failed',
  'too_old',
  // statements
  'missing',
  'bound',
] as const;

/**
 * Judges one attestation. Every fact it uses comes from its input, and every date it uses is the pinned block's, so the same
 * input gives the same answer on every machine at every time. A missing presentation is "absent"; anything else is "valid"
 * only if every check passed.
 */
export function evaluateAttestation(input: AttestationInput): AttestationDecoded {
  if (input.presentation === null)
    return {
      status: 'absent',
      presentationSha256: null,
      statements: [],
      credential: null,
      contextBlock: null,
      checks: [],
    };

  const checks: AttestationCheck[] = [];
  const add = (name: string, result: CheckResult, detail?: string): void =>
    void checks.push(detail === undefined ? { name, result } : { name, result, detail });
  const statementNames = input.requirement.statements.map((s) => `statement:${s.type}`);

  // 1. the hash: the presentation is the one the owner anchored
  let sha: string | null = null;
  let hashDetail: string | undefined;
  try {
    const bytes = presentationCanonicalBytes(input.presentation);
    if (bytes.length > MAX_PRESENTATION_BYTES) hashDetail = 'too_large';
    else sha = sha256Hex(bytes);
  } catch {
    hashDetail = 'not_canonical';
  }
  if (hashDetail === undefined && sha !== null) {
    if (input.anchor === null) hashDetail = 'anchor_absent';
    else {
      const anchored = parseAnchor(input.anchor);
      if (anchored === null) hashDetail = 'anchor_malformed';
      else if (anchored !== sha) hashDetail = 'mismatch';
    }
  }
  if (hashDetail !== undefined) {
    add('hash', 'fail', hashDetail);
    for (const name of ['proof', 'status', 'owner', 'nonce', 'context', 'freshness', ...statementNames])
      add(name, 'skip', 'hash_failed');
    return {
      status: 'invalid',
      presentationSha256: sha,
      statements: [],
      credential: null,
      contextBlock: null,
      checks,
    };
  }
  add('hash', 'pass');

  // 2. the proof, read and verified at the pinned block
  const proof = input.proof;
  if (proof === null || !proof.verified) {
    add('proof', 'fail', proof?.why ?? 'reads_unavailable');
    for (const name of ['status', 'owner', 'nonce', 'context', 'freshness', ...statementNames])
      add(name, 'skip', skipNotProven);
    return {
      status: 'invalid',
      presentationSha256: sha,
      statements: [],
      credential: proof?.credId
        ? { credId: proof.credId, account: proof.account, status: proof.status }
        : null,
      contextBlock: null,
      checks,
    };
  }
  add('proof', 'pass');

  // 3. the credential is Active at the pinned block (the SDK returns the status beside the result, so it is required here)
  if (proof.status === 'Active') add('status', 'pass');
  else add('status', 'fail', proof.status === null ? 'unknown' : proof.status.toLowerCase());

  // 4. the credential belongs to the account that owns the selected agent
  if (proof.account !== null && proof.account === input.expected.owner) add('owner', 'pass');
  else add('owner', 'fail', proof.account === null ? 'no_account' : 'other_account');

  // 5. the nonce and the resource id are the ones for this agent and this owner
  if (proof.nonce !== input.expected.nonce) add('nonce', 'fail', 'nonce');
  else if (proof.resourceId !== input.expected.resourceId) add('nonce', 'fail', 'resource');
  else add('nonce', 'pass');

  // 6. the context block is a real, finalized block that the pinned block does not precede, and the one the proof names
  const ctx = input.contextBlock;
  const pinnedMs = Date.parse(input.pinnedSlotTime);
  let contextOk = false;
  let ageSeconds: string | null = null;
  if (ctx === null || proof.contextBlockHash === null || ctx.hash !== proof.contextBlockHash) {
    add('context', 'fail', ctx === null ? 'not_looked_up' : 'hash_mismatch');
  } else if (!ctx.found || ctx.slotTime === null) {
    add('context', 'fail', 'unknown_block');
  } else if (!ctx.finalized) {
    add('context', 'fail', 'not_finalized');
  } else {
    const ctxMs = Date.parse(ctx.slotTime);
    if (ctxMs > pinnedMs) add('context', 'fail', 'after_pinned');
    else {
      contextOk = true;
      ageSeconds = String(Math.floor((pinnedMs - ctxMs) / 1000));
      add('context', 'pass');
    }
  }

  // 7. freshness: the context block is within the allowed age of the pinned block, by the two blocks' slot times
  if (!contextOk || ctx === null || ctx.slotTime === null) add('freshness', 'skip', 'context_failed');
  else if (pinnedMs - Date.parse(ctx.slotTime) <= input.requirement.maxAgeSeconds * 1000)
    add('freshness', 'pass');
  else add('freshness', 'fail', 'too_old');

  // 8. each required statement is present and its bound holds on the pinned block's date
  const pinnedYmd = ymdOfUnix(Math.floor(pinnedMs / 1000));
  for (const requirement of input.requirement.statements) {
    const outcome = checkStatement(requirement, proof.statements, pinnedYmd);
    if (outcome.ok) add(`statement:${requirement.type}`, 'pass');
    else add(`statement:${requirement.type}`, 'fail', outcome.detail);
  }

  const valid = checks.every((c) => c.result === 'pass');
  return {
    status: valid ? 'valid' : 'invalid',
    presentationSha256: sha,
    statements: proof.statements,
    credential: { credId: proof.credId ?? '', account: proof.account, status: proof.status },
    contextBlock: ctx === null ? null : { hash: ctx.hash, slotTime: ctx.slotTime, ageSeconds },
    checks,
  };
}

/** The first check that failed, as the detail of an attestation_invalid refusal. */
export function firstFailure(decoded: AttestationDecoded): AttestationFailure {
  const failed = decoded.checks.find((c) => c.result === 'fail');
  const name = failed?.name ?? 'proof';
  return (ATTESTATION_FAILURES as readonly string[]).includes(name) ? (name as AttestationFailure) : 'proof';
}

/**
 * Applies the seller's attestation policy to an accepted verdict. It is called only for a payment that was otherwise
 * accepted, and it only ever makes a verdict stricter, and only in "require" mode:
 *   record   never refuses. A missing or failed attestation is recorded in the receipt and the payment is accepted.
 *   require  a missing attestation refuses attestation_required, and any failed check refuses attestation_invalid with the
 *            name of the first failed check. A failed attestation is never accepted.
 */
export function applyAttestation(args: {
  verdict: VerdictV2;
  decoded: DecodedV2;
  mode: 'record' | 'require';
  attestation: AttestationDecoded;
}): { verdict: VerdictV2; decoded: DecodedV2 } {
  const decoded: DecodedV2 = { ...args.decoded, attestation: args.attestation };
  if (args.verdict.decision !== 'accept' || args.mode === 'record' || args.attestation.status === 'valid')
    return { verdict: args.verdict, decoded };
  if (args.attestation.status === 'absent')
    return { verdict: { decision: 'refuse', reason: 'attestation_required' }, decoded };
  return {
    verdict: { decision: 'refuse', reason: 'attestation_invalid', detail: firstFailure(args.attestation) },
    decoded,
  };
}

/**
 * The reference to a presentation that a payment carries at `extensions["allegedly-autonomous"].attestation`: the SHA-256
 * of its canonical bytes, as `{ sha256 }`. The presentation itself is not in the payment. It is 6.6 KB with three statements
 * and made the PAYMENT-SIGNATURE header 12.9 KB (measured), so the agent uploads it to the seller first and the payment
 * names it by hash. Returns null when the payment carries no well-formed reference.
 */
export function presentationRefOf(paymentPayload: unknown, key: string): string | null {
  if (!isObject(paymentPayload)) return null;
  const extensions = paymentPayload['extensions'];
  if (!isObject(extensions)) return null;
  const mine = extensions[key];
  if (!isObject(mine) || !Object.prototype.hasOwnProperty.call(mine, 'attestation')) return null;
  const ref = mine['attestation'];
  if (!isObject(ref) || Object.keys(ref).length !== 1) return null;
  const sha = ref['sha256'];
  return typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha) ? sha : null;
}

/** Looks up an uploaded presentation by the SHA-256 of its canonical bytes. null: there is none. It must not throw. */
export type PresentationLookup = (sha256: string) => Promise<unknown | null>;
