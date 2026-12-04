import { MAX_METADATA_BYTES } from './registry.js';
import type { DecodedV2, VerdictV2 } from './types-v2.js';

/**
 * An owner mandate: limits the owner of an agent writes on the agent token, which the gate enforces on payments signed by
 * the agent's key. It is one metadata entry on the token:
 *
 *   key    aa/mandate
 *   value  v=1;owner=<account>;net=<eip155:chainId>;asset=<0x address>;max=<atomic units>;payees=<0x address>|<0x address>;exp=<unix seconds>
 *
 * The value is plain ASCII with no quotes and no spaces (the registry refuses a quote, an ampersand, an apostrophe, angle
 * brackets, a backtick and control characters, observed on testnet). `v`, `owner`, `net` and `exp` are required. `asset`,
 * `max` and `payees` are optional, and at least one of them must be present. A duplicate field, an unknown field, a
 * character the grammar does not use, or a bad value makes the mandate malformed.
 */
export const MANDATE_KEY = 'aa/mandate';

/** The most bytes the value may hold: the registry's 486-byte limit is for key plus value together. */
export const MANDATE_MAX_VALUE_BYTES = MAX_METADATA_BYTES - MANDATE_KEY.length;

export const MANDATE_STATUSES = ['absent', 'stale', 'malformed', 'expired', 'valid'] as const;
export type MandateStatus = (typeof MANDATE_STATUSES)[number];
export const MANDATE_POLICIES = ['off', 'enforce', 'require'] as const;
export type MandatePolicy = (typeof MANDATE_POLICIES)[number];
/** What a mandate_violation names. */
export const MANDATE_FIELDS = ['malformed', 'expired', 'network', 'asset', 'max', 'payee'] as const;
export type MandateField = (typeof MANDATE_FIELDS)[number];

/** A mandate as parsed. Numbers stay decimal strings, and addresses are lowercase, so that a receipt holds one form. */
export interface ParsedMandate {
  owner: string;
  net: string;
  asset?: string;
  max?: string;
  payees?: string[];
  exp: string;
}

/** What a receipt records about the mandate of the selected agent at the pinned block. */
export interface MandateDecoded {
  status: MandateStatus;
  /** The stored bytes as lowercase hex, or null when the agent has no entry. */
  valueHex: string | null;
  /** Present only when the status is valid. */
  parsed?: ParsedMandate;
  /** Whether the mandate names the agent's current owner. Null when there is no mandate to read an owner from. */
  ownerMatches: boolean | null;
}

const ALLOWED_CHARS = /^[A-Za-z0-9=;:|]+$/;
const ACCOUNT = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
const NET = /^eip155:(0|[1-9][0-9]{0,19})$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^(0|[1-9][0-9]{0,77})$/;
const EXP = /^[1-9][0-9]{0,11}$/;
const MAX_UINT256 = (1n << 256n) - 1n;
/** More payees than fit in the value anyway, so the list length has its own cap. */
const MAX_PAYEES = 16;
const FIELDS = ['v', 'owner', 'net', 'asset', 'max', 'payees', 'exp'] as const;
type Field = (typeof FIELDS)[number];

export type MandateParse = { ok: true; mandate: ParsedMandate } | { ok: false; why: string };
const bad = (why: string): MandateParse => ({ ok: false, why });

/** Parses a mandate value strictly. It never throws. */
export function parseMandate(text: string): MandateParse {
  if (typeof text !== 'string' || text.length === 0) return bad('the value is empty');
  if (text.length > MANDATE_MAX_VALUE_BYTES)
    return bad(`the value is longer than ${MANDATE_MAX_VALUE_BYTES} bytes`);
  if (!ALLOWED_CHARS.test(text)) return bad('the value has a character the grammar does not use');
  const fields = new Map<Field, string>();
  for (const segment of text.split(';')) {
    const at = segment.indexOf('=');
    if (at <= 0 || segment.indexOf('=', at + 1) !== -1) return bad('a field is not name=value');
    const name = segment.slice(0, at);
    const value = segment.slice(at + 1);
    if (!(FIELDS as readonly string[]).includes(name)) return bad(`unknown field ${name.slice(0, 20)}`);
    if (value.length === 0) return bad(`the field ${name} has no value`);
    if (fields.has(name as Field)) return bad(`the field ${name} is given twice`);
    fields.set(name as Field, value);
  }
  if (fields.get('v') !== '1') return bad('v must be 1');
  const owner = fields.get('owner');
  if (owner === undefined || !ACCOUNT.test(owner)) return bad('owner is not a Concordium account address');
  const net = fields.get('net');
  if (net === undefined || !NET.test(net)) return bad('net is not eip155:<chain id>');
  const exp = fields.get('exp');
  if (exp === undefined || !EXP.test(exp)) return bad('exp is not a positive unix time in seconds');

  const mandate: ParsedMandate = { owner, net, exp };
  const asset = fields.get('asset');
  if (asset !== undefined) {
    if (!ADDRESS.test(asset)) return bad('asset is not an address');
    mandate.asset = asset.toLowerCase();
  }
  const max = fields.get('max');
  if (max !== undefined) {
    if (!UINT.test(max) || BigInt(max) > MAX_UINT256) return bad('max is not an amount in atomic units');
    mandate.max = max;
  }
  const payees = fields.get('payees');
  if (payees !== undefined) {
    const list = payees.split('|');
    if (list.length > MAX_PAYEES) return bad(`more than ${MAX_PAYEES} payees`);
    if (!list.every((p) => ADDRESS.test(p))) return bad('a payee is not an address');
    const lower = list.map((p) => p.toLowerCase());
    if (new Set(lower).size !== lower.length) return bad('a payee is given twice');
    mandate.payees = lower;
  }
  if (asset === undefined && max === undefined && payees === undefined)
    return bad('at least one of asset, max and payees must be present');
  return { ok: true, mandate };
}

export interface MandateInput {
  owner: string;
  net: string;
  exp: string | number | bigint;
  asset?: string;
  max?: string | number | bigint;
  payees?: string[];
}

/** The value for a mandate, in the one order the grammar is written in. Throws if it would not parse. */
export function buildMandate(input: MandateInput): string {
  const parts = [`v=1`, `owner=${input.owner}`, `net=${input.net}`];
  if (input.asset !== undefined) parts.push(`asset=${input.asset}`);
  if (input.max !== undefined) parts.push(`max=${String(input.max)}`);
  if (input.payees !== undefined) parts.push(`payees=${input.payees.join('|')}`);
  parts.push(`exp=${String(input.exp)}`);
  const value = parts.join(';');
  const parsed = parseMandate(value);
  if (!parsed.ok) throw new Error(`not a valid mandate: ${parsed.why}`);
  return value;
}

const textOf = (valueHex: string): string | null => {
  if (!/^([0-9a-f]{2})*$/.test(valueHex)) return null;
  const bytes = valueHex.match(/../g) ?? [];
  // only the printable ASCII the grammar can contain: any other byte is not a mandate
  if (bytes.some((b) => parseInt(b, 16) < 0x20 || parseInt(b, 16) > 0x7e)) return null;
  return bytes.map((b) => String.fromCharCode(parseInt(b, 16))).join('');
};

/**
 * What a stored value means for an agent, at one block.
 *
 * - absent: no entry, or an empty one (an empty value is how an entry is cleared).
 * - malformed: the bytes are not a mandate.
 * - stale: it names another owner than the agent's current on-chain owner, for example after a transfer. A mandate is
 *   never enforced against an owner it does not name.
 * - expired: `exp` is at or before the pinned block's slot time. The clock is the block's, never the local one.
 * - valid.
 */
export function assessMandate(input: {
  valueHex: string | null;
  /** The agent's current owner on chain, at the same pinned block. */
  agentOwner: string;
  /** The slot time of the pinned block, in unix seconds. */
  slotUnix: number;
}): MandateDecoded {
  const { valueHex, agentOwner, slotUnix } = input;
  if (valueHex === null || valueHex === '') return { status: 'absent', valueHex, ownerMatches: null };
  const text = textOf(valueHex);
  const parsed = text === null ? null : parseMandate(text);
  if (parsed === null || !parsed.ok) return { status: 'malformed', valueHex, ownerMatches: null };
  const ownerMatches = parsed.mandate.owner === agentOwner;
  if (!ownerMatches) return { status: 'stale', valueHex, ownerMatches };
  if (BigInt(parsed.mandate.exp) <= BigInt(slotUnix)) return { status: 'expired', valueHex, ownerMatches };
  return { status: 'valid', valueHex, parsed: parsed.mandate, ownerMatches };
}

/** What a payment is, as far as a mandate cares. */
export interface MandatePayment {
  network: string;
  asset: string;
  /** The recipient the authorization pays. */
  payTo: string;
  /** The amount the authorization moves, in atomic units. */
  value: string;
}

/** The first field of a valid mandate that the payment breaks, or null. */
export function mandateBreaks(mandate: ParsedMandate, payment: MandatePayment): MandateField | null {
  if (payment.network !== mandate.net) return 'network';
  if (mandate.asset !== undefined && payment.asset.toLowerCase() !== mandate.asset) return 'asset';
  if (mandate.max !== undefined && BigInt(payment.value) > BigInt(mandate.max)) return 'max';
  if (mandate.payees !== undefined && !mandate.payees.includes(payment.payTo.toLowerCase())) return 'payee';
  return null;
}

/**
 * Applies the owner mandate to a decision that accepted. It is a pure function of the stored bytes, the pinned block's
 * slot time, the agent's owner and the payment, so a replay reaches the same answer from the recorded read.
 *
 * - "off": nothing is read and nothing changes (the caller does not call this).
 * - "enforce": absent and stale are recorded and accepted. Malformed and expired refuse with mandate_violation. A valid
 *   mandate refuses with mandate_violation, naming the field, when the payment breaks it.
 * - "require": as "enforce", and absent and stale refuse with mandate_required.
 */
export function applyMandate(input: {
  verdict: VerdictV2;
  decoded: DecodedV2;
  policy: Exclude<MandatePolicy, 'off'>;
  valueHex: string | null;
  slotUnix: number;
  agentOwner: string;
  payment: MandatePayment;
}): { verdict: VerdictV2; decoded: DecodedV2 } {
  const mandate = assessMandate({
    valueHex: input.valueHex,
    agentOwner: input.agentOwner,
    slotUnix: input.slotUnix,
  });
  const decoded: DecodedV2 = { ...input.decoded, mandate };
  const refuse = (verdict: VerdictV2) => ({ verdict, decoded });
  const violation = (field: MandateField) =>
    refuse({ decision: 'refuse', reason: 'mandate_violation', detail: { field } });
  switch (mandate.status) {
    case 'absent':
    case 'stale':
      return input.policy === 'require'
        ? refuse({ decision: 'refuse', reason: 'mandate_required' })
        : { verdict: input.verdict, decoded };
    case 'malformed':
      return violation('malformed');
    case 'expired':
      return violation('expired');
    case 'valid': {
      const broken = mandateBreaks(mandate.parsed as ParsedMandate, input.payment);
      return broken === null ? { verdict: input.verdict, decoded } : violation(broken);
    }
  }
}
