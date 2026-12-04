// Generates spec/vectors/receipt-log-v1.vectors.json (the seller's receipt log, its anchors, and the agent log) and
// spec/vectors/bundle-v1.vectors.json (dispute bundles, one clean and several tampered).
//
// Provenance. The receipts in the bundle vectors are real: their bodies are what the resolver produced from the recorded reads of
// the live Concordium testnet (the fixtures of test/fixtures/namespaces), signed by a throwaway recorder key. The log entries,
// the anchors and the agent entries are CONSTRUCTED over those receipts by this script: no register-data transaction exists
// for these anchors (the txHash and block of an anchor record are made up and marked so), which is why the vectors check an
// anchor offline only; the live anchors of the receipt-log checks are in evidence/receipt-log-and-bundles and in the threat model. Every broken case
// states by hand which entry or part breaks and why, and the script refuses to write a vector the implementation disagrees with.
//
// Usage: AA_VECTOR_KEY_FILE=<throwaway key file> pnpm --filter @allegedly-autonomous/core exec tsx scripts/generate-log-vectors.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import { buildAgentLogEntry, verifyAgentLog, type AgentLogEntry } from '../src/agent-log.js';
import { buildBundle, manifestMessage, verifyBundleOffline, type Bundle } from '../src/bundle.js';
import { bytesToHex } from '../src/bytes.js';
import { canonicalHash } from '../src/canonical-json.js';
import { CHAIN_GENESIS } from '../src/hash-chain.js';
import { finalizeReceiptV2, recorderFromAccount, withSettlement } from '../src/receipt.js';
import {
  ANCHOR_BYTES,
  ANCHOR_TAG,
  REGISTER_DATA_MAX_BYTES,
  buildReceiptLogEntry,
  decodeLogAnchor,
  encodeLogAnchor,
  verifyAnchorsOffline,
  verifyReceiptLog,
  type AnchorRecord,
  type ReceiptLogEntry,
} from '../src/receipt-log.js';
import { resolveV2 } from '../src/resolver-v2.js';
import type { Policy } from '../src/types.js';
import type { ReceiptV2 } from '../src/types-v2.js';
import { loadNamespaceCase, namespaceCaseNames } from '../test/support/fixtures.js';
import { RecordedChainReader } from '../test/support/recorded-reader.js';

const keyFile = process.env['AA_VECTOR_KEY_FILE'];
if (!keyFile) throw new Error('set AA_VECTOR_KEY_FILE to the path of a throwaway recorder key file');
const account = privateKeyToAccount(readFileSync(keyFile, 'utf8').trim() as `0x${string}`);
const recorder = recorderFromAccount(account);
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '../../../spec/vectors');
mkdirSync(out, { recursive: true });
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const SELLER = '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C';
const ORIGIN = 'http://127.0.0.1:4021';
const NOW = 2_000_000_000;

// ---------------------------------------------------------------------------------------------------------------------------
// Real receipts, from the recorded reads

const receipts: ReceiptV2[] = [];
const seen = new Set<string>();
for (const shift of [0, 7]) {
  for (const name of namespaceCaseNames()) {
    const c = loadNamespaceCase(name);
    const { body } = await resolveV2({
      paymentPayload: c.paymentPayload,
      requirements: c.requirements,
      policy: c.policy as Policy,
      reader: new RecordedChainReader(c.calls),
      nowUnix: c.nowUnix + shift,
      recorder: { address: account.address },
    });
    const receipt = await finalizeReceiptV2(body, { recorder });
    if (!seen.has(receipt.id)) {
      seen.add(receipt.id);
      receipts.push(receipt);
    }
  }
}
const settled = new Set(receipts.filter((_, i) => i % 2 === 0).map((r) => r.id));
const settlementOf = (r: ReceiptV2) => ({ network: 'eip155:84532', transactionHash: `0x${r.id}` });
const served = (r: ReceiptV2): ReceiptV2 => (settled.has(r.id) ? withSettlement(r, settlementOf(r)) : r);
const payerOf = (r: ReceiptV2): string => r.body.payer?.address ?? '';

const entries: ReceiptLogEntry[] = [];
let head: { seq: string; hash: string } | null = null;
const push = (kind: 'receipt' | 'settlement', id: string, at: number): void => {
  const entry = buildReceiptLogEntry({ kind, receiptId: id, recordedAtUnix: String(at) }, head);
  entries.push(entry);
  head = { seq: entry.seq, hash: entry.hash };
};
receipts.forEach((r, i) => {
  push('receipt', r.id, 1_700_000_000 + i);
  if (settled.has(r.id)) push('settlement', r.id, 1_700_000_000 + i);
});
const counts = new Map<string, number>();
for (const r of receipts) counts.set(payerOf(r), (counts.get(payerOf(r)) ?? 0) + 1);
const payer = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];

const anchorAt = (seq: number, tag: number): AnchorRecord => ({
  // constructed: no transaction has this hash
  txHash: `${tag.toString(16).padStart(2, '0')}${'ab'.repeat(31)}`,
  block: `${tag.toString(16).padStart(2, '0')}${'cd'.repeat(31)}`,
  seq: entries[seq - 1]!.seq,
  head: entries[seq - 1]!.hash,
  seller: SELLER,
  atUnix: String(1_700_001_000 + seq),
});

// ---------------------------------------------------------------------------------------------------------------------------
// Receipt log vectors

interface Expect {
  ok: boolean;
  count?: number;
  head?: { seq: string; hash: string } | null;
  index?: number;
  seq?: string | null;
  reason?: string;
}
const expectOf = (result: ReturnType<typeof verifyReceiptLog>): Expect =>
  result.ok
    ? { ok: true, count: result.count, head: result.head }
    : { ok: false, index: result.break.index, seq: result.break.seq, reason: result.break.reason };

const logs: {
  name: string;
  note: string;
  entries: unknown[];
  expect: Expect;
  segment?: { firstPrev: string; firstSeq: string };
}[] = [];
function addLog(
  name: string,
  note: string,
  list: unknown[],
  intended: Expect,
  segment?: { firstPrev: string; firstSeq: string },
): void {
  const got = expectOf(verifyReceiptLog(list, segment ? { segment: true, ...segment } : {}));
  if (JSON.stringify(got) !== JSON.stringify(intended))
    throw new Error(
      `${name}: the implementation says ${JSON.stringify(got)}, the vector says ${JSON.stringify(intended)}`,
    );
  logs.push({ name, note, entries: list, expect: intended, ...(segment ? { segment } : {}) });
}
const lastHead = { seq: entries.at(-1)!.seq, hash: entries.at(-1)!.hash };
addLog(
  'valid',
  'A log over real receipts: a receipt entry for each, then a settlement entry for each settled one. Every hash is the canonical hash of its entry without the hash.',
  clone(entries),
  { ok: true, count: entries.length, head: lastHead },
);
addLog('valid-empty', 'A log with no entries verifies, and has no head.', [], {
  ok: true,
  count: 0,
  head: null,
});
{
  const copy = clone(entries);
  copy[3]!.receiptId = 'f'.repeat(64);
  addLog(
    'changed-receipt-id',
    'The receipt id of entry 4 is changed. Its own hash no longer matches: entry 4 is the first that breaks.',
    copy,
    { ok: false, index: 3, seq: '4', reason: 'hash_mismatch' },
  );
}
{
  const copy = clone(entries);
  copy[4]!.recordedAtUnix = '1';
  addLog('changed-time', 'The time of entry 5 is changed: its own hash no longer matches.', copy, {
    ok: false,
    index: 4,
    seq: '5',
    reason: 'hash_mismatch',
  });
}
{
  const copy = clone(entries);
  copy.splice(4, 1);
  addLog(
    'deleted-entry',
    'Entry 5 is deleted, and the rest left as they were: the seqs have a gap. The entry after the deletion is the first that breaks.',
    copy,
    { ok: false, index: 4, seq: '6', reason: 'seq_not_contiguous' },
  );
}
{
  const copy = clone(entries);
  [copy[2], copy[3]] = [copy[3]!, copy[2]!];
  addLog('swapped-entries', 'Entries 3 and 4 are swapped: the first of them is out of order.', copy, {
    ok: false,
    index: 2,
    seq: '4',
    reason: 'seq_not_contiguous',
  });
}
{
  const copy = clone(entries);
  copy[0]!.prev = '1'.repeat(64);
  addLog('wrong-first-prev', 'The first entry does not start from 64 zeros.', copy, {
    ok: false,
    index: 0,
    seq: '1',
    reason: 'prev_mismatch',
  });
}
{
  const copy = clone(entries);
  const changed = { ...copy[3]!, recordedAtUnix: '1' };
  copy[3] = { ...changed, hash: canonicalHash((({ hash: _h, ...rest }) => rest)(changed)) };
  addLog(
    'changed-and-rehashed',
    'Entry 4 is changed and its own hash recomputed: it is internally consistent, and the chain breaks at the NEXT entry, whose prev is the old hash.',
    copy,
    { ok: false, index: 4, seq: '5', reason: 'prev_mismatch' },
  );
}
{
  const copy = clone(entries);
  (copy[1] as unknown as Record<string, unknown>)['receiptId'] = 'abc';
  addLog('malformed-receipt-id', 'A receipt id that is not 64 lowercase hex characters.', copy, {
    ok: false,
    index: 1,
    seq: '2',
    reason: 'entry_malformed',
  });
}
{
  const copy = clone(entries);
  (copy[1] as unknown as Record<string, unknown>)['seq'] = 2;
  addLog(
    'number-for-seq',
    'A seq written as a JSON number: every number in these formats is a decimal string.',
    copy,
    { ok: false, index: 1, seq: null, reason: 'entry_malformed' },
  );
}
{
  const copy = clone(entries);
  (copy[2] as unknown as Record<string, unknown>)['body'] = {};
  addLog('extra-field', 'A field beyond the six: the log holds ids and hashes, never a body.', copy, {
    ok: false,
    index: 2,
    seq: '3',
    reason: 'entry_malformed',
  });
}
{
  const first = buildReceiptLogEntry(
    { kind: 'settlement', receiptId: entries[0]!.receiptId, recordedAtUnix: '1' },
    null,
  );
  addLog(
    'settlement-without-receipt',
    'A settlement entry for a receipt that has no entry before it.',
    [first],
    { ok: false, index: 0, seq: '1', reason: 'settlement_without_receipt' },
  );
}
{
  const a = buildReceiptLogEntry(
    { kind: 'receipt', receiptId: entries[0]!.receiptId, recordedAtUnix: '1' },
    null,
  );
  const b = buildReceiptLogEntry(
    { kind: 'receipt', receiptId: entries[0]!.receiptId, recordedAtUnix: '2' },
    a,
  );
  addLog('receipt-logged-twice', 'The same receipt id logged as a receipt twice.', [a, b], {
    ok: false,
    index: 1,
    seq: '2',
    reason: 'receipt_id_repeated',
  });
}
addLog(
  'valid-segment',
  'Entries 4 to 8 of the valid log, checked as a segment from the prev and seq they start at (a bundle holds a segment).',
  clone(entries.slice(3, 8)),
  { ok: true, count: 5, head: { seq: entries[7]!.seq, hash: entries[7]!.hash } },
  { firstPrev: entries[2]!.hash, firstSeq: '4' },
);
addLog(
  'segment-wrong-start',
  'The same segment, said to start from the genesis prev.',
  clone(entries.slice(3, 8)),
  { ok: false, index: 0, seq: '4', reason: 'prev_mismatch' },
  { firstPrev: CHAIN_GENESIS, firstSeq: '4' },
);

// anchors against the log, offline
const anchorCases: {
  name: string;
  note: string;
  log: string;
  anchors: unknown[];
  expect: { index: number; reason: string } | null;
}[] = [];
function addAnchors(
  name: string,
  note: string,
  list: unknown[],
  intended: { index: number; reason: string } | null,
  logName = 'valid',
): void {
  const target = logs.find((l) => l.name === logName)!.entries as ReceiptLogEntry[];
  const got = verifyAnchorsOffline(target, list);
  const gotExpect = got === null ? null : { index: got.index, reason: got.reason };
  if (JSON.stringify(gotExpect) !== JSON.stringify(intended))
    throw new Error(
      `${name}: the implementation says ${JSON.stringify(gotExpect)}, the vector says ${JSON.stringify(intended)}`,
    );
  anchorCases.push({ name, note, log: logName, anchors: list, expect: intended });
}
addAnchors(
  'anchors-match',
  'Two anchors whose heads are the hashes of the log entries at their seqs.',
  [anchorAt(4, 1), anchorAt(9, 2)],
  null,
);
addAnchors(
  'anchor-wrong-head',
  'The second anchor names the right seq and a head that is not that entry.',
  [anchorAt(4, 1), { ...anchorAt(9, 2), head: 'd'.repeat(64) }],
  { index: 1, reason: 'anchor_head_not_in_log' },
);
addAnchors(
  'anchor-seq-past-the-log',
  'An anchor at a seq the log does not reach.',
  [{ ...anchorAt(4, 1), seq: '9999' }],
  { index: 0, reason: 'anchor_seq_not_in_log' },
);
{
  // what a seller that removed receipt 1 entirely and chained the rest again would show: the log verifies, the anchor does not
  const omitted = entries[0]!.receiptId;
  const kept = entries.filter((e) => e.receiptId !== omitted);
  let h: { seq: string; hash: string } | null = null;
  const rebuilt = kept.map((e) => {
    const n = buildReceiptLogEntry(
      { kind: e.kind, receiptId: e.receiptId, recordedAtUnix: e.recordedAtUnix },
      h,
    );
    h = { seq: n.seq, hash: n.hash };
    return n;
  });
  addLog(
    'rebuilt-after-omission',
    'The log of a seller that removed one receipt from before an anchor and chained everything after it again: it VERIFIES on its own. Only the anchor, made before, shows it (see anchors-against-rebuilt).',
    rebuilt,
    { ok: true, count: rebuilt.length, head: { seq: rebuilt.at(-1)!.seq, hash: rebuilt.at(-1)!.hash } },
  );
  addAnchors(
    'anchors-against-rebuilt',
    'The anchors made before the omission, against the rebuilt log: the first anchor no longer matches.',
    [anchorAt(4, 1), anchorAt(9, 2)],
    { index: 0, reason: 'anchor_head_not_in_log' },
    'rebuilt-after-omission',
  );
}

// anchor data: the bytes a register-data transaction carries
const anchorData: {
  name: string;
  claim?: { seller: string; seq: string; head: string };
  hex: string;
  valid: boolean;
}[] = [];
for (const [name, seq] of [
  ['seq-1', '1'],
  ['seq-258', '258'],
  ['seq-large', '9999999999999999999'],
] as const) {
  const claim = { seller: SELLER, seq, head: entries.at(-1)!.hash };
  const bytes = encodeLogAnchor(claim);
  if (bytes.length !== ANCHOR_BYTES) throw new Error('anchor length');
  anchorData.push({ name, claim, hex: bytesToHex(bytes), valid: true });
}
{
  const good = encodeLogAnchor({ seller: SELLER, seq: '5', head: entries[0]!.hash });
  const bad = (name: string, bytes: Uint8Array): void => {
    if (decodeLogAnchor(bytes) !== null) throw new Error(`${name} should not decode`);
    anchorData.push({ name, hex: bytesToHex(bytes), valid: false });
  };
  bad('too-short', good.subarray(0, 80));
  bad('too-long', new Uint8Array([...good, 0]));
  bad(
    'wrong-tag',
    Uint8Array.from(good, (b, i) => (i === 8 ? 0x32 : b)),
  );
  bad(
    'seq-zero',
    Uint8Array.from(good, (b, i) => (i >= 41 && i < 49 ? 0 : b)),
  );
  bad(
    'seq-over-19-digits',
    Uint8Array.from(good, (b, i) => (i === 41 ? 0x8b : b)),
  );
}

// the agent log
const agentEntries: AgentLogEntry[] = [];
{
  let h: { seq: string; hash: string } | null = null;
  for (const r of receipts.filter((x) => payerOf(x) === payer).slice(0, 4)) {
    const requirements = (r.body.payment as unknown as { requirements: Record<string, string> }).requirements;
    const entry = buildAgentLogEntry(
      {
        sellerOrigin: ORIGIN,
        receiptIdHeader: r.id,
        settlementTx: settled.has(r.id) ? settlementOf(r).transactionHash : null,
        rail: 'evm',
        payer: payerOf(r),
        payTo: requirements['payTo']!,
        amount: requirements['amount']!,
        asset: requirements['asset']!,
        block: null,
        payeeCheck: {
          policy: 'record',
          checked: true,
          accountable: true,
          reason: 'accountable',
          owner: SELLER,
          token: '9a06000000000000',
          namespace: 'eip155:84532',
          block: null,
        },
        outcome: 'paid',
      },
      h,
    );
    agentEntries.push(entry);
    h = { seq: entry.seq, hash: entry.hash };
  }
}
const agentLogs: { name: string; note: string; entries: unknown[]; expect: Expect }[] = [];
function addAgent(name: string, note: string, list: unknown[], intended: Expect): void {
  const got = expectOf(verifyAgentLog(list));
  if (JSON.stringify(got) !== JSON.stringify(intended))
    throw new Error(`${name}: ${JSON.stringify(got)} vs ${JSON.stringify(intended)}`);
  agentLogs.push({ name, note, entries: list, expect: intended });
}
addAgent(
  'valid',
  'An agent log: one entry for each payment the agent made to the seller, each with the receipt id and settlement the seller named.',
  clone(agentEntries),
  {
    ok: true,
    count: agentEntries.length,
    head: { seq: agentEntries.at(-1)!.seq, hash: agentEntries.at(-1)!.hash },
  },
);
{
  const copy = clone(agentEntries);
  copy[1]!.amount = '999999';
  addAgent('changed-amount', 'The amount of entry 2 is changed after it was written.', copy, {
    ok: false,
    index: 1,
    seq: '2',
    reason: 'hash_mismatch',
  });
}
{
  const copy = clone(agentEntries);
  copy.splice(1, 1);
  addAgent('deleted-entry', 'Entry 2 is deleted.', copy, {
    ok: false,
    index: 1,
    seq: '3',
    reason: 'seq_not_contiguous',
  });
}
{
  const copy = clone(agentEntries);
  (copy[0] as unknown as Record<string, unknown>)['outcome'] = 'shrugged';
  addAgent('unknown-outcome', 'An outcome that is not one of the six.', copy, {
    ok: false,
    index: 0,
    seq: '1',
    reason: 'entry_malformed',
  });
}

const logDoc = {
  description:
    'Test vectors for the seller receipt log (receipt-log-v1.schema.json), its anchors, and the paying agent log (agent-log-v1.schema.json). The hash of an entry is the lowercase hex SHA-256 of the RFC 8785 canonical UTF-8 form of the entry without its hash; the first prev is 64 zeros. The receipt ids are those of real receipts (their bodies are what the resolver produced from reads recorded on the live Concordium testnet); the entries, anchors and agent entries are constructed over them. The txHash and block of an anchor record are made up: no transaction has them, so an anchor is checked against the log only. Every broken case says which entry breaks first and why.',
  provenance: {
    receipts: 'recorded (reads of the live testnet), signed by a throwaway recorder key',
    logsAndAnchors: 'constructed',
  },
  entryHashAlgorithm:
    'lowercase hex of SHA-256 over the RFC 8785 canonical UTF-8 bytes of the entry without its hash field',
  genesisPrev: CHAIN_GENESIS,
  anchor: {
    tag: ANCHOR_TAG,
    bytes: ANCHOR_BYTES,
    registerDataLimitBytes: REGISTER_DATA_MAX_BYTES,
    layout:
      'tag (9 ASCII bytes), seller account address (32 bytes), seq (8 bytes, big endian), head hash (32 bytes)',
  },
  logs,
  anchorCases,
  anchorData,
  agentLogs,
};
writeFileSync(resolve(out, 'receipt-log-v1.vectors.json'), `${JSON.stringify(logDoc, null, 2)}\n`);

// ---------------------------------------------------------------------------------------------------------------------------
// Bundle vectors

const relationship = { kind: 'evm-address' as const, value: payer.toLowerCase() };
const all = receipts.map(served);
const mine = receipts.filter((r) => payerOf(r) === payer);
const lastMine = entries.filter((e) => mine.some((r) => r.id === e.receiptId)).at(-1)!;
const anchors = [
  anchorAt(Math.max(1, Number(lastMine.seq) - 2), 1),
  anchorAt(Math.min(entries.length, Number(lastMine.seq) + 1), 2),
];
const built = await buildBundle({
  relationship,
  receipts: all,
  logEntries: entries,
  anchors,
  agentEntries,
  recorder,
  nowUnix: NOW,
});
const base: Bundle = built.bundle;

async function resign(b: Bundle): Promise<Bundle> {
  const next = clone(b);
  const hashes = new Map<string, string>();
  for (const r of next.receipts) hashes.set(`receipt/${r.id}`, canonicalHash(r));
  if (next.log) {
    hashes.set('log/entries', canonicalHash(next.log.entries));
    hashes.set('log/anchors', canonicalHash(next.log.anchors));
  }
  if (next.agentLog) hashes.set('agentLog/entries', canonicalHash(next.agentLog.entries));
  next.manifest.parts = [...hashes.entries()]
    .map(([name, sha256]) => ({ name, sha256 }))
    .sort((a, b2) => (a.name < b2.name ? -1 : 1));
  next.manifestSignature = await recorder.signMessage(manifestMessage(next.manifest));
  return next;
}

interface BundleVector {
  name: string;
  note: string;
  /** The string the ORIGINAL manifest was signed over: a variant whose manifest differs does not match it. */
  signedMessage: string;
  bundle: Bundle;
  /** The offline checks that fail, by name (the implementation's names), by hand. */
  expectFailing: string[];
  /** A fragment the first failing check's detail must contain, when the vector is about naming a part. */
  detailContains?: { check: string; text: string };
}
const bundleVectors: BundleVector[] = [];
const signedMessage = manifestMessage(base.manifest);
async function addBundle(
  name: string,
  note: string,
  bundle: Bundle,
  expectFailing: string[],
  detailContains?: BundleVector['detailContains'],
  resigned = false,
): Promise<void> {
  const report = await verifyBundleOffline(bundle);
  const failing = report.checks.filter((c) => c.result === 'fail').map((c) => c.name);
  if (JSON.stringify(failing) !== JSON.stringify(expectFailing))
    throw new Error(
      `${name}: the implementation fails ${JSON.stringify(failing)}, the vector says ${JSON.stringify(expectFailing)}`,
    );
  if (detailContains) {
    const check = report.checks.find((c) => c.name === detailContains.check)!;
    if (!check.detail.includes(detailContains.text))
      throw new Error(`${name}: ${detailContains.check} says "${check.detail}"`);
  }
  // a bundle whose manifest was signed again carries a signature over ITS manifest; one that was only edited still carries the
  // signature over the original
  const signed = resigned ? manifestMessage(bundle.manifest) : signedMessage;
  bundleVectors.push({
    name,
    note,
    signedMessage: signed,
    bundle,
    expectFailing,
    ...(detailContains ? { detailContains } : {}),
  });
}
await addBundle(
  'valid',
  'A bundle of the receipts of one payer, the log segment that covers them with its two anchors, and the agent entries. Every offline check passes.',
  clone(base),
  [],
);
{
  const b = clone(base);
  const target = b.receipts[1]!;
  (target.body as unknown as { observedAtUnix: string }).observedAtUnix = '1';
  await addBundle(
    'tampered-receipt',
    'One field of one receipt is changed: the part hash of that receipt is no longer the one in the manifest, and its id is no longer the hash of its body.',
    b,
    ['parts.hashes', 'receipts'],
    { check: 'parts.hashes', text: `receipt/${target.id}` },
  );
}
{
  const b = clone(base);
  b.log!.entries[1]!.recordedAtUnix = '1';
  await addBundle(
    'tampered-log-entry',
    'One entry of the log segment is changed: the log/entries part no longer has its hash, and the chain breaks.',
    b,
    ['parts.hashes', 'log.segment'],
    { check: 'parts.hashes', text: 'log/entries' },
  );
}
{
  const b = clone(base);
  b.log!.anchors[0]!.atUnix = '1';
  await addBundle(
    'tampered-anchor',
    'One field of one anchor is changed: the log/anchors part no longer has its hash.',
    b,
    ['parts.hashes'],
    { check: 'parts.hashes', text: 'log/anchors' },
  );
}
{
  const b = clone(base);
  b.manifest.relationship.value = '0x0000000000000000000000000000000000000001';
  await addBundle(
    'manifest-changed',
    'A field of the manifest is changed: the manifest signature no longer verifies, and the receipts are not of that relationship.',
    b,
    ['manifest.signature', 'receipts'],
    { check: 'manifest.signature', text: 'not to' },
  );
}
{
  const b = clone(base);
  b.receipts.push(all.find((r) => payerOf(r) !== payer)!);
  await addBundle(
    'extra-receipt',
    'A receipt of another payer, which the manifest does not list, is added: it is not listed, it is not of the relationship, and it is in no entry of the segment.',
    b,
    ['parts.hashes', 'receipts', 'log.contains'],
    { check: 'parts.hashes', text: 'is not listed in the manifest' },
  );
}
{
  const b = clone(base);
  const gone = b.receipts[0]!.id;
  b.log!.entries = b.log!.entries.filter((e) => e.receiptId !== gone);
  await addBundle(
    'receipt-not-in-log',
    'A receipt is taken out of the log segment, and the manifest signed again: the segment no longer chains, and the receipt is in no entry.',
    await resign(b),
    ['log.segment', 'log.contains'],
    undefined,
    true,
  );
}
{
  const live = receipts.find(
    (r) => !settled.has(r.id) && payerOf(r) === payer && r.body.payment.payloadKind === 'evm-exact-eip3009',
  );
  if (live !== undefined) {
    const b = clone(base);
    const validBefore = Number(
      (live.body.payment as unknown as { authorization: { validBefore: string } }).authorization.validBefore,
    );
    b.manifest.createdAtUnix = String(validBefore - 100);
    b.manifestSignature = await recorder.signMessage(manifestMessage(b.manifest));
    await addBundle(
      'live-authorization',
      'The manifest says the bundle was made before the authorization of one receipt expired: that receipt must not be in a bundle. The manifest is signed again, so only the receipt check fails.',
      b,
      ['receipts'],
      { check: 'receipts', text: 'live authorization' },
      true,
    );
  }
}
const bundleDoc = {
  description:
    'Test vectors for the dispute bundle (bundle-v1.schema.json). The receipts are real: their bodies are what the resolver produced from reads recorded on the live Concordium testnet, signed by a throwaway recorder key. The log segment, the anchors and the agent entries are constructed over them (see receipt-log-v1.vectors.json). Each vector carries the bundle and, by hand, which offline checks must fail. The part hash of a part is the SHA-256 of the RFC 8785 canonical form of its value; the manifest is signed over the prefix allegedly-autonomous/bundle/v1: and the SHA-256 of its canonical form (signedMessage is that string for the clean bundle). An independent verifier in Python checks the hashes, the chain and the message; the signature (secp256k1) is checked by the TypeScript verifier only.',
  provenance: { receipts: 'recorded', logSegmentAnchorsAgentLog: 'constructed' },
  signaturePrefix: 'allegedly-autonomous/bundle/v1:',
  recorder: account.address,
  vectors: bundleVectors,
};
writeFileSync(resolve(out, 'bundle-v1.vectors.json'), `${JSON.stringify(bundleDoc, null, 2)}\n`);
console.log(
  `wrote receipt-log-v1.vectors.json (${logs.length} logs, ${anchorCases.length} anchor cases, ${anchorData.length} anchor data, ${agentLogs.length} agent logs) and bundle-v1.vectors.json (${bundleVectors.length} bundles)`,
);
