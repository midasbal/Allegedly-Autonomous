import { recoverMessageAddress } from 'viem';
import { AccountAddress } from '@concordium/web-sdk';
import { isAgentLogEntry, verifyAgentLog, type AgentLogEntry } from './agent-log.js';
import { compareReceiptToAgentEntry } from './audit.js';
import { canonicalHash } from './canonical-json.js';
import type { ChainReader } from './chain/reader.js';
import { CHAIN_GENESIS, DECIMAL, HEX64, isRecord } from './hash-chain.js';
import { isPublishable } from './publishable.js';
import { receiptId, verifyRecorderSignature, type Recorder } from './receipt.js';
import {
  parseAnchorRecord,
  verifyAnchorsOffline,
  verifyAnchorsOnline,
  verifyReceiptLog,
  type AnchorRecord,
  type ReceiptLogEntry,
} from './receipt-log.js';
import { validateReceipt } from './receipt-validate.js';
import { replay, type ReplayOptions } from './replay.js';
import type { Hex } from './types.js';
import type { AnyReceipt } from './types-v2.js';

// A dispute case file: the receipts of one relationship (a payer key or account, or an agent token) that are safe to publish, the
// segment of the seller's receipt log that covers them with its anchors, and optionally the agent's own log entries, with a
// manifest of the SHA-256 of every part, signed by the seller's recorder key under a prefix of its own.
//
// What a bundle shows OFFLINE: it is self-consistent. The manifest was signed by the recorder it names, every part is the part the
// manifest hashes, every receipt is the receipt its id says and is signed by its recorder, every receipt is in the log segment,
// and the segment is an unbroken chain. It says nothing about the chain: an offline check cannot tell a receipt that replays from
// one made up with a valid signature. Only ONLINE does it replay every receipt and read every anchor from a node, and node
// answers are not signed: that check is only as good as the node the verifier trusts.

export const BUNDLE_VERSION = '1';
export const BUNDLE_TYPE = 'allegedly-autonomous/bundle';
/** The prefix of what the recorder signs on a manifest. It differs from the receipt prefixes, so a signature cannot move. */
export const BUNDLE_SIGNATURE_PREFIX = 'allegedly-autonomous/bundle/v1:';

export type RelationshipKind = 'evm-address' | 'evm-key' | 'ccd-account' | 'agent-token';
export interface Relationship {
  kind: RelationshipKind;
  value: string;
}

export interface BundlePart {
  /** `receipt/<id>`, `log/entries`, `log/anchors` or `agentLog/entries`. */
  name: string;
  /** SHA-256 of the RFC 8785 canonical form of the part's value. */
  sha256: string;
}

export interface BundleManifest {
  type: typeof BUNDLE_TYPE;
  version: typeof BUNDLE_VERSION;
  createdAtUnix: string;
  relationship: Relationship;
  recorder: { address: string };
  /** How many receipts of the relationship were held back (a live authorization) and so are not in the bundle. */
  heldBack: string;
  /** Sorted by name. */
  parts: BundlePart[];
  /** The covered segment of the seller's receipt log, or null when no receipt is in the bundle. */
  log: {
    fromSeq: string;
    toSeq: string;
    /** The `prev` of the segment's first entry: 64 zeros when the segment starts the log. */
    firstPrev: string;
    /** The hash of the segment's last entry. */
    head: string;
    /** Whether an anchor at the segment's last seq is in the bundle: the segment is then covered by that anchor. */
    anchored: boolean;
  } | null;
  agentLog: { fromSeq: string; toSeq: string; firstPrev: string; head: string } | null;
}

export interface Bundle {
  v: typeof BUNDLE_VERSION;
  manifest: BundleManifest;
  /** The recorder's EIP-191 signature over `BUNDLE_SIGNATURE_PREFIX` + the SHA-256 of the canonical manifest. */
  manifestSignature: Hex;
  receipts: AnyReceipt[];
  log: { entries: ReceiptLogEntry[]; anchors: AnchorRecord[] } | null;
  agentLog: { entries: AgentLogEntry[] } | null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Relationships

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const COMPRESSED_KEY = /^0[23][0-9a-f]{64}$/;
const TOKEN = /^[0-9a-f]{16}$/;

/** A relationship as the person wrote it, or null when it is none of a payer address, a payer key, an account, an agent token. */
export function parseRelationship(text: string): Relationship | null {
  if (EVM_ADDRESS.test(text)) return { kind: 'evm-address', value: text.toLowerCase() };
  if (COMPRESSED_KEY.test(text)) return { kind: 'evm-key', value: text };
  if (TOKEN.test(text)) return { kind: 'agent-token', value: text };
  try {
    if (AccountAddress.fromBase58(text).address === text) return { kind: 'ccd-account', value: text };
  } catch {
    // not an account
  }
  return null;
}

/** Whether a v2 receipt is part of the relationship: made for that payer key or account, or for that agent. */
export function receiptMatchesRelationship(receipt: AnyReceipt, relationship: Relationship): boolean {
  if (receipt.v !== '2') return false;
  const body = receipt.body as unknown as Record<string, any>;
  const payer = body['payer'] as { address?: string; publicKey?: string } | null | undefined;
  const selected = body['decoded']?.selected as Record<string, unknown> | null | undefined;
  switch (relationship.kind) {
    case 'evm-address':
      return typeof payer?.address === 'string' && payer.address.toLowerCase() === relationship.value;
    case 'evm-key':
      return payer?.publicKey === relationship.value;
    case 'agent-token':
      return (
        selected?.['tokenId'] === relationship.value || body['payment']?.tokenClaim === relationship.value
      );
    case 'ccd-account':
      return (
        payer?.address === relationship.value ||
        selected?.['owner'] === relationship.value ||
        selected?.['keyOwner'] === relationship.value
      );
  }
}

// ---------------------------------------------------------------------------------------------------------------------------
// Building

const partName = (receipt: AnyReceipt): string => `receipt/${receipt.id}`;
const sha = (value: unknown): string => canonicalHash(value);

/** The string the recorder signs for a manifest. */
export const manifestMessage = (manifest: BundleManifest): string =>
  `${BUNDLE_SIGNATURE_PREFIX}${canonicalHash(manifest)}`;

export interface BuildBundleInput {
  relationship: Relationship;
  /** Every receipt the seller's store holds, with its settlement addendum attached, as the store serves it. */
  receipts: readonly AnyReceipt[];
  /** The seller's whole receipt log (verified by the caller, or this function refuses). */
  logEntries: readonly ReceiptLogEntry[];
  anchors: readonly AnchorRecord[];
  agentEntries?: readonly AgentLogEntry[];
  recorder: Recorder;
  nowUnix: number;
}

export interface BuildBundleResult {
  bundle: Bundle;
  /** Receipts of the relationship that were left out because their authorization is live. */
  heldBack: number;
}

/**
 * Builds a case file. Only receipts that are safe to publish go in (`isPublishable`: never one with a live authorization). The
 * log segment runs from the first logged entry of those receipts to the last, and on to the first anchor at or after it, so that
 * the whole segment is bound by that anchor. The agent's entries, when given, are the segment of its log around the payments it
 * made on these receipts.
 */
export async function buildBundle(input: BuildBundleInput): Promise<BuildBundleResult> {
  const log = verifyReceiptLog(input.logEntries);
  if (!log.ok)
    throw new Error(
      `the seller's receipt log does not verify (entry ${log.break.seq ?? '?'}: ${log.break.reason})`,
    );
  const mine = input.receipts.filter((r) => receiptMatchesRelationship(r, input.relationship));
  const publishable = mine.filter((r) => isPublishable(r, input.nowUnix));
  const heldBack = mine.length - publishable.length;
  const ids = new Set(publishable.map((r) => r.id));

  const parts: BundlePart[] = publishable.map((r) => ({ name: partName(r), sha256: sha(r) }));
  let logPart: Bundle['log'] = null;
  let logMeta: BundleManifest['log'] = null;
  if (publishable.length > 0) {
    const relevant = input.logEntries.filter((e) => ids.has(e.receiptId));
    if (relevant.length === 0) throw new Error('none of the bundle receipts is in the seller log');
    const from = BigInt(relevant[0]!.seq);
    let to = BigInt(relevant[relevant.length - 1]!.seq);
    const covering = [...input.anchors]
      .filter((a) => BigInt(a.seq) >= to)
      .sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1))[0];
    if (covering !== undefined) to = BigInt(covering.seq);
    const entries = input.logEntries.filter((e) => BigInt(e.seq) >= from && BigInt(e.seq) <= to);
    const anchors = input.anchors.filter((a) => BigInt(a.seq) >= from && BigInt(a.seq) <= to);
    const firstPrev = from === 1n ? CHAIN_GENESIS : input.logEntries[Number(from) - 2]!.hash;
    logPart = { entries: [...entries], anchors: [...anchors] };
    logMeta = {
      fromSeq: from.toString(),
      toSeq: to.toString(),
      firstPrev,
      head: entries[entries.length - 1]!.hash,
      anchored: covering !== undefined,
    };
    parts.push({ name: 'log/entries', sha256: sha(logPart.entries) });
    parts.push({ name: 'log/anchors', sha256: sha(logPart.anchors) });
  }

  let agentPart: Bundle['agentLog'] = null;
  let agentMeta: BundleManifest['agentLog'] = null;
  if (input.agentEntries !== undefined) {
    const agent = verifyAgentLog(input.agentEntries);
    if (!agent.ok)
      throw new Error(
        `the agent log does not verify (entry ${agent.break.seq ?? '?'}: ${agent.break.reason})`,
      );
    const relevant = input.agentEntries.filter(
      (e) => e.receiptIdHeader !== null && ids.has(e.receiptIdHeader),
    );
    if (relevant.length > 0) {
      const from = BigInt(relevant[0]!.seq);
      const to = BigInt(relevant[relevant.length - 1]!.seq);
      const entries = input.agentEntries.filter((e) => BigInt(e.seq) >= from && BigInt(e.seq) <= to);
      agentPart = { entries: [...entries] };
      agentMeta = {
        fromSeq: from.toString(),
        toSeq: to.toString(),
        firstPrev: from === 1n ? CHAIN_GENESIS : input.agentEntries[Number(from) - 2]!.hash,
        head: entries[entries.length - 1]!.hash,
      };
      parts.push({ name: 'agentLog/entries', sha256: sha(agentPart.entries) });
    }
  }

  parts.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const manifest: BundleManifest = {
    type: BUNDLE_TYPE,
    version: BUNDLE_VERSION,
    createdAtUnix: String(input.nowUnix),
    relationship: input.relationship,
    recorder: { address: input.recorder.address },
    heldBack: String(heldBack),
    parts,
    log: logMeta,
    agentLog: agentMeta,
  };
  const manifestSignature = await input.recorder.signMessage(manifestMessage(manifest));
  return {
    bundle: {
      v: BUNDLE_VERSION,
      manifest,
      manifestSignature,
      receipts: publishable,
      log: logPart,
      agentLog: agentPart,
    },
    heldBack,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Verifying

export type BundleCheckResult = 'pass' | 'fail' | 'warn' | 'skip';
export interface BundleCheck {
  name: string;
  result: BundleCheckResult;
  detail: string;
}
export interface BundleReport {
  checks: BundleCheck[];
  ok: boolean;
  /** What the checks that ran can and cannot tell: offline is self-consistency, only online reads the chain. */
  scope: string;
}

export const OFFLINE_SCOPE =
  'OFFLINE: this checks that the bundle is self-consistent (the signatures, the hashes, the log chain, that every receipt is in the log). It does not check the chain: a receipt that does not replay would pass here. Run with --online to replay every receipt and read every anchor from a node you trust.';
export const ONLINE_SCOPE =
  'ONLINE: this also replayed every receipt against the chain and read every anchor transaction, through the node the verifier is configured to use. Node answers are not signed: the result is only as good as that node.';

const SIG = /^0x[0-9a-fA-F]{130}$/;
const exact = (v: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(v).length === keys.length && keys.every((k) => k in v);

function manifestShape(m: unknown): m is BundleManifest {
  if (
    !isRecord(m) ||
    !exact(m, [
      'type',
      'version',
      'createdAtUnix',
      'relationship',
      'recorder',
      'heldBack',
      'parts',
      'log',
      'agentLog',
    ])
  )
    return false;
  if (m['type'] !== BUNDLE_TYPE || m['version'] !== BUNDLE_VERSION) return false;
  if (typeof m['createdAtUnix'] !== 'string' || !DECIMAL.test(m['createdAtUnix'])) return false;
  if (typeof m['heldBack'] !== 'string' || !DECIMAL.test(m['heldBack'])) return false;
  const rel = m['relationship'];
  if (!isRecord(rel) || !exact(rel, ['kind', 'value']) || typeof rel['value'] !== 'string') return false;
  if (!['evm-address', 'evm-key', 'ccd-account', 'agent-token'].includes(rel['kind'] as string)) return false;
  const rec = m['recorder'];
  if (
    !isRecord(rec) ||
    !exact(rec, ['address']) ||
    typeof rec['address'] !== 'string' ||
    !EVM_ADDRESS.test(rec['address'])
  )
    return false;
  const parts = m['parts'];
  if (!Array.isArray(parts) || parts.length > 4096) return false;
  for (const p of parts) {
    if (!isRecord(p) || !exact(p, ['name', 'sha256'])) return false;
    if (
      typeof p['name'] !== 'string' ||
      !/^(receipt\/[0-9a-f]{64}|log\/entries|log\/anchors|agentLog\/entries)$/.test(p['name'])
    )
      return false;
    if (typeof p['sha256'] !== 'string' || !HEX64.test(p['sha256'])) return false;
  }
  const log = m['log'];
  if (log !== null) {
    if (!isRecord(log) || !exact(log, ['fromSeq', 'toSeq', 'firstPrev', 'head', 'anchored'])) return false;
    if (typeof log['fromSeq'] !== 'string' || !DECIMAL.test(log['fromSeq'])) return false;
    if (typeof log['toSeq'] !== 'string' || !DECIMAL.test(log['toSeq'])) return false;
    if (typeof log['firstPrev'] !== 'string' || !HEX64.test(log['firstPrev'])) return false;
    if (typeof log['head'] !== 'string' || !HEX64.test(log['head'])) return false;
    if (typeof log['anchored'] !== 'boolean') return false;
  }
  const agent = m['agentLog'];
  if (agent !== null) {
    if (!isRecord(agent) || !exact(agent, ['fromSeq', 'toSeq', 'firstPrev', 'head'])) return false;
    for (const k of ['fromSeq', 'toSeq'])
      if (typeof agent[k] !== 'string' || !DECIMAL.test(agent[k] as string)) return false;
    for (const k of ['firstPrev', 'head'])
      if (typeof agent[k] !== 'string' || !HEX64.test(agent[k] as string)) return false;
  }
  return true;
}

/** Whether a value has the top-level form of a bundle. */
export function bundleShapeProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'the bundle is not an object';
  if (!exact(value, ['v', 'manifest', 'manifestSignature', 'receipts', 'log', 'agentLog']))
    return 'the bundle does not have exactly the fields v, manifest, manifestSignature, receipts, log and agentLog';
  if (value['v'] !== BUNDLE_VERSION) return 'the bundle has a version this verifier does not know';
  if (typeof value['manifestSignature'] !== 'string' || !SIG.test(value['manifestSignature']))
    return 'the manifest signature is not a 65-byte signature';
  if (!Array.isArray(value['receipts']) || value['receipts'].length > 4096) return 'receipts is not a list';
  if (!manifestShape(value['manifest'])) return 'the manifest is malformed';
  const log = value['log'];
  if (
    log !== null &&
    (!isRecord(log) ||
      !exact(log, ['entries', 'anchors']) ||
      !Array.isArray(log['entries']) ||
      !Array.isArray(log['anchors']))
  )
    return 'the log part is malformed';
  const agent = value['agentLog'];
  if (agent !== null && (!isRecord(agent) || !exact(agent, ['entries']) || !Array.isArray(agent['entries'])))
    return 'the agent log part is malformed';
  return null;
}

/** The value of a part, by name. */
function partValue(bundle: Bundle, name: string): unknown {
  if (name.startsWith('receipt/'))
    return bundle.receipts.find((r) => isRecord(r) && `receipt/${(r as { id?: unknown }).id}` === name);
  if (name === 'log/entries') return bundle.log?.entries;
  if (name === 'log/anchors') return bundle.log?.anchors;
  if (name === 'agentLog/entries') return bundle.agentLog?.entries;
  return undefined;
}

/**
 * Checks a bundle offline. Every check that fails names the part or the entry that broke it. A `fail` anywhere makes the report
 * not ok; a `warn` does not.
 */
export async function verifyBundleOffline(value: unknown): Promise<BundleReport> {
  const checks: BundleCheck[] = [];
  const add = (name: string, result: BundleCheckResult, detail: string): void =>
    void checks.push({ name, result, detail });
  const done = (): BundleReport => ({
    checks,
    ok: !checks.some((c) => c.result === 'fail'),
    scope: OFFLINE_SCOPE,
  });

  const shape = bundleShapeProblem(value);
  if (shape !== null) {
    add('bundle.shape', 'fail', shape);
    return done();
  }
  add('bundle.shape', 'pass', 'the bundle has the form of a bundle');
  const bundle = value as Bundle;
  const manifest = bundle.manifest;

  // 1. the manifest signature
  try {
    const recovered = await recoverMessageAddress({
      message: manifestMessage(manifest),
      signature: bundle.manifestSignature,
    });
    if (recovered.toLowerCase() === manifest.recorder.address.toLowerCase())
      add('manifest.signature', 'pass', `the manifest is signed by ${recovered}, the recorder it names`);
    else
      add(
        'manifest.signature',
        'fail',
        `the manifest signature recovers to ${recovered}, not to ${manifest.recorder.address}`,
      );
  } catch {
    add('manifest.signature', 'fail', 'the manifest signature could not be verified');
  }

  // 2. every part is the part the manifest hashes, and nothing is outside the manifest
  const listed = new Set(manifest.parts.map((p) => p.name));
  const present = new Set<string>([
    ...bundle.receipts.map(
      (r) => `receipt/${(isRecord(r) ? (r as { id?: unknown }).id : undefined) as string}`,
    ),
    ...(bundle.log === null ? [] : ['log/entries', 'log/anchors']),
    ...(bundle.agentLog === null ? [] : ['agentLog/entries']),
  ]);
  let partsBroken = false;
  for (const part of manifest.parts) {
    const found = partValue(bundle, part.name);
    if (found === undefined) {
      add('parts.hashes', 'fail', `${part.name} is listed in the manifest and is not in the bundle`);
      partsBroken = true;
      break;
    }
    let hash: string;
    try {
      hash = sha(found);
    } catch {
      hash = '';
    }
    if (hash !== part.sha256) {
      add('parts.hashes', 'fail', `${part.name}: its SHA-256 is not the one in the manifest`);
      partsBroken = true;
      break;
    }
  }
  if (!partsBroken) {
    const stray = [...present].find((n) => !listed.has(n));
    if (stray !== undefined) {
      add('parts.hashes', 'fail', `${stray} is in the bundle and is not listed in the manifest`);
      partsBroken = true;
    }
  }
  if (!partsBroken)
    add(
      'parts.hashes',
      'pass',
      `all ${manifest.parts.length} parts are the parts the manifest hashes, and nothing else is in the bundle`,
    );

  // 3. every receipt: its form, its id, its recorder signature, that it is publishable, that it is of the relationship
  let receiptsBroken = false;
  for (const receipt of bundle.receipts) {
    const label = `receipt/${(receipt as { id?: string }).id ?? '?'}`;
    const problems = validateReceipt(receipt);
    if (problems.length > 0) {
      add('receipts', 'fail', `${label}: ${problems[0]!.slice(0, 120)}`);
      receiptsBroken = true;
      break;
    }
    if (receiptId(receipt.body) !== receipt.id) {
      add('receipts', 'fail', `${label}: its id is not the hash of its body`);
      receiptsBroken = true;
      break;
    }
    const signature = await verifyRecorderSignature(receipt);
    if (!signature.present || !signature.ok) {
      add('receipts', 'fail', `${label}: no valid recorder signature (${signature.detail})`);
      receiptsBroken = true;
      break;
    }
    if (!isPublishable(receipt, Number(manifest.createdAtUnix))) {
      add(
        'receipts',
        'fail',
        `${label}: it carried a live authorization when the bundle was made, and must not be in a bundle`,
      );
      receiptsBroken = true;
      break;
    }
    if (!receiptMatchesRelationship(receipt, manifest.relationship)) {
      add('receipts', 'fail', `${label}: it is not a receipt of the relationship the manifest names`);
      receiptsBroken = true;
      break;
    }
  }
  if (!receiptsBroken)
    add(
      'receipts',
      'pass',
      `${bundle.receipts.length} receipts: each is what its id says, is signed by its recorder, is safe to publish and is of the relationship`,
    );
  const recorders = new Set(bundle.receipts.map((r) => (r.body.recorder?.address ?? '').toLowerCase()));
  if (bundle.receipts.length > 0) {
    if (recorders.size === 1 && recorders.has(manifest.recorder.address.toLowerCase()))
      add('receipts.recorder', 'pass', 'the receipts and the manifest are signed by the same recorder');
    else
      add(
        'receipts.recorder',
        'warn',
        'the receipts are not all signed by the recorder that signed the manifest',
      );
  }

  // 4. the log segment, the receipts in it, and its anchors
  if (manifest.log === null || bundle.log === null) {
    add(
      'log.segment',
      bundle.receipts.length === 0 ? 'skip' : 'fail',
      bundle.receipts.length === 0
        ? 'the bundle holds no receipt, so no log segment'
        : 'the bundle holds receipts and no log segment',
    );
  } else {
    const chain = verifyReceiptLog(bundle.log.entries, {
      segment: true,
      firstPrev: manifest.log.firstPrev,
      firstSeq: manifest.log.fromSeq,
    });
    if (!chain.ok) {
      add(
        'log.segment',
        'fail',
        `log entry ${chain.break.seq ?? `at position ${chain.break.index}`}: ${chain.break.reason}`,
      );
    } else if (
      chain.head === null ||
      chain.head.seq !== manifest.log.toSeq ||
      chain.head.hash !== manifest.log.head
    ) {
      add('log.segment', 'fail', 'the segment does not end where the manifest says it does');
    } else {
      add(
        'log.segment',
        'pass',
        `entries ${manifest.log.fromSeq} to ${manifest.log.toSeq} form an unbroken chain from the prev the manifest names`,
      );
    }
    const inLog = new Map<string, { receipt: boolean; settlement: boolean }>();
    for (const e of bundle.log.entries) {
      const slot = inLog.get(e.receiptId) ?? { receipt: false, settlement: false };
      if (e.kind === 'receipt') slot.receipt = true;
      else slot.settlement = true;
      inLog.set(e.receiptId, slot);
    }
    const lacking = bundle.receipts.find((r) => {
      const slot = inLog.get(r.id);
      return slot === undefined || !slot.receipt || (r.settlement !== undefined && !slot.settlement);
    });
    if (lacking !== undefined)
      add(
        'log.contains',
        'fail',
        `receipt/${lacking.id} is not in the log segment (or its settlement is not)`,
      );
    else
      add(
        'log.contains',
        'pass',
        'every receipt in the bundle, and every settlement it carries, is in the log segment',
      );
    const anchorProblem = verifyAnchorsOffline(bundle.log.entries, bundle.log.anchors);
    if (anchorProblem !== null)
      add(
        'log.anchors',
        'fail',
        `anchor at position ${anchorProblem.index} (seq ${anchorProblem.seq ?? '?'}): ${anchorProblem.reason}`,
      );
    else if (bundle.log.anchors.length === 0)
      add(
        'log.anchors',
        'warn',
        'no anchor is in this bundle: the segment is a chain, and nothing says when it existed',
      );
    else if (!manifest.log.anchored) {
      // the entries up to the last anchor in the segment existed by the block of that anchor; the ones after it are only a chain
      const through = bundle.log.anchors.reduce((m, a) => (BigInt(a.seq) > m ? BigInt(a.seq) : m), 0n);
      add(
        'log.anchors',
        'warn',
        `the anchors cover entries ${manifest.log.fromSeq} to ${through}; entries ${through + 1n} to ${manifest.log.toSeq} come after the last anchor in the bundle: they are a chain, and nothing says when they existed`,
      );
    } else if (!bundle.log.anchors.some((a) => parseAnchorRecord(a)?.seq === manifest.log!.toSeq))
      add(
        'log.anchors',
        'fail',
        'the manifest says the segment is anchored at its last entry and no anchor is there',
      );
    else
      add(
        'log.anchors',
        'pass',
        `${bundle.log.anchors.length} anchors match the entries they name; the last covers the segment`,
      );
  }

  // 5. the agent's entries
  if (manifest.agentLog !== null && bundle.agentLog !== null) {
    const chain = verifyAgentLog(bundle.agentLog.entries, {
      firstPrev: manifest.agentLog.firstPrev,
      firstSeq: manifest.agentLog.fromSeq,
    });
    if (!chain.ok)
      add(
        'agentLog.segment',
        'fail',
        `agent log entry ${chain.break.seq ?? `at position ${chain.break.index}`}: ${chain.break.reason}`,
      );
    else if (
      chain.head === null ||
      chain.head.seq !== manifest.agentLog.toSeq ||
      chain.head.hash !== manifest.agentLog.head
    )
      add('agentLog.segment', 'fail', 'the agent log segment does not end where the manifest says it does');
    else
      add(
        'agentLog.segment',
        'pass',
        `agent entries ${manifest.agentLog.fromSeq} to ${manifest.agentLog.toSeq} form an unbroken chain`,
      );
    const byId = new Map(bundle.receipts.map((r) => [r.id, r]));
    let disagreement: string | null = null;
    let named = 0;
    for (const e of bundle.agentLog.entries) {
      if (!isAgentLogEntry(e as unknown as Record<string, unknown>) || e.receiptIdHeader === null) continue;
      const receipt = byId.get(e.receiptIdHeader);
      if (receipt === undefined) continue;
      named++;
      const differences = compareReceiptToAgentEntry(receipt, e);
      if (differences.length > 0 && disagreement === null)
        disagreement = `agent entry ${e.seq} and receipt/${receipt.id} differ in: ${differences.join(', ')}`;
    }
    if (disagreement !== null) add('agentLog.agrees', 'fail', disagreement);
    else add('agentLog.agrees', 'pass', `${named} agent entries agree with the receipts they name`);
  } else {
    add('agentLog.segment', 'skip', 'no agent log in the bundle');
  }
  return done();
}

export interface OnlineOptions {
  reader: ChainReader;
  replayOptions?: Omit<ReplayOptions, 'reader'>;
}

/**
 * The offline checks, then the chain's: every receipt replayed against the node (all of its checks, including the recorder's own
 * accountability), and every anchor read from the node (finalized, sent by the seller, carrying the claimed seq and head). Only
 * this is a check of the chain, and only as good as the node.
 */
export async function verifyBundleOnline(value: unknown, options: OnlineOptions): Promise<BundleReport> {
  const offline = await verifyBundleOffline(value);
  const checks = [...offline.checks];
  const add = (name: string, result: BundleCheckResult, detail: string): void =>
    void checks.push({ name, result, detail });
  const bundle = value as Bundle;
  if (bundleShapeProblem(value) === null) {
    for (const receipt of bundle.receipts) {
      try {
        const report = await replay(receipt, { ...(options.replayOptions ?? {}), reader: options.reader });
        const failed = report.checks.filter((c) => c.result === 'fail').map((c) => c.name);
        if (failed.length > 0)
          add(
            `replay:${receipt.id.slice(0, 12)}`,
            'fail',
            `receipt/${receipt.id}: failed ${failed.join(', ')}`,
          );
        else
          add(`replay:${receipt.id.slice(0, 12)}`, 'pass', `receipt/${receipt.id} replays against the chain`);
      } catch (error) {
        add(
          `replay:${receipt.id.slice(0, 12)}`,
          'fail',
          `receipt/${receipt.id}: could not be replayed (${error instanceof Error ? error.message.slice(0, 100) : 'error'})`,
        );
      }
    }
    if (bundle.log === null) add('anchors.online', 'skip', 'no log segment');
    else if (bundle.log.anchors.length === 0) add('anchors.online', 'warn', 'no anchor to read');
    else {
      try {
        const problem = await verifyAnchorsOnline(bundle.log.entries, bundle.log.anchors, options.reader);
        if (problem !== null)
          add(
            'anchors.online',
            'fail',
            `anchor at position ${problem.index} (seq ${problem.seq ?? '?'}): ${problem.reason}`,
          );
        else
          add(
            'anchors.online',
            'pass',
            `${bundle.log.anchors.length} anchor transactions are finalized, sent by the seller and carry the claimed seq and head`,
          );
      } catch (error) {
        add(
          'anchors.online',
          'fail',
          `the anchors could not be read (${error instanceof Error ? error.message.slice(0, 100) : 'error'})`,
        );
      }
    }
  }
  return { checks, ok: !checks.some((c) => c.result === 'fail'), scope: ONLINE_SCOPE };
}
