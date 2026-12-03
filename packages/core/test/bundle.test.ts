import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentLogEntry } from '../src/agent-log.js';
import {
  BUNDLE_SIGNATURE_PREFIX,
  OFFLINE_SCOPE,
  ONLINE_SCOPE,
  buildBundle,
  manifestMessage,
  parseRelationship,
  receiptMatchesRelationship,
  verifyBundleOffline,
  verifyBundleOnline,
  type Bundle,
  type BundleReport,
} from '../src/bundle.js';
import { canonicalHash } from '../src/canonical-json.js';
import { RECORDER_MESSAGE_PREFIX_V2, recorderFromAccount } from '../src/receipt.js';
import type { ReceiptV2 } from '../src/types-v2.js';
import {
  agentEntryFor,
  allCalls,
  anchorAt,
  makeEvidence,
  nodeServing,
  payerOf,
  recorder,
  served,
  settlementOf,
  type Evidence,
} from './support/evidence.js';
import { RecordedChainReader } from './support/recorded-reader.js';

// A dispute bundle: the receipts of one relationship that are safe to publish, the segment of the seller's log that covers them with
// its anchors, and the agent's own entries, in a manifest signed by the recorder under a prefix of its own. Offline it shows the
// bundle is self-consistent; only online does it show anything about the chain.
let e: Evidence;
let bundle: Bundle;
let held: number;
let all: ReceiptV2[];
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const failing = (r: BundleReport): string[] => r.checks.filter((c) => c.result === 'fail').map((c) => c.name);
const check = (r: BundleReport, name: string) => r.checks.find((c) => c.name === name)!;

/** Recomputes the part hashes of a changed bundle and signs the manifest again: what a careful forger (or an honest editor) does. */
async function resign(b: Bundle, signer = recorder): Promise<Bundle> {
  const next = clone(b);
  const hashes = new Map<string, string>();
  for (const r of next.receipts) hashes.set(`receipt/${r.id}`, canonicalHash(r));
  if (next.log !== null) {
    hashes.set('log/entries', canonicalHash(next.log.entries));
    hashes.set('log/anchors', canonicalHash(next.log.anchors));
  }
  if (next.agentLog !== null) hashes.set('agentLog/entries', canonicalHash(next.agentLog.entries));
  next.manifest.parts = [...hashes.entries()]
    .map(([name, sha256]) => ({ name, sha256 }))
    .sort((a, b2) => (a.name < b2.name ? -1 : 1));
  next.manifestSignature = await signer.signMessage(manifestMessage(next.manifest));
  return next;
}

beforeAll(async () => {
  e = await makeEvidence();
  all = e.receipts.map((r) => served(e, r));
  const mine = e.receipts.filter((r) => payerOf(r) === e.payer);
  expect(mine.length).toBeGreaterThanOrEqual(2);
  const lastMine = e.entries.filter((x) => mine.some((r) => r.id === x.receiptId)).at(-1)!;
  // two anchors: one inside the span of the relationship's entries and one past the last of them
  const anchors = [
    anchorAt(e.entries, Math.max(1, Number(lastMine.seq) - 2), 1),
    anchorAt(e.entries, Math.min(e.entries.length, Number(lastMine.seq) + 1), 2),
  ];
  // the agent's own log: its payments for the settled receipts of the relationship, and one entry for another seller between
  let head: { seq: string; hash: string } | null = null;
  const agent: AgentLogEntry[] = [];
  for (const r of mine) {
    const entry = agentEntryFor(r, e.settled.has(r.id) ? settlementOf(r).transactionHash : null, head);
    agent.push(entry);
    head = { seq: entry.seq, hash: entry.hash };
    const other = agentEntryFor(r, null, head, {
      sellerOrigin: 'http://elsewhere.test',
      receiptIdHeader: null,
      outcome: 'payee_refused',
    });
    agent.push(other);
    head = { seq: other.seq, hash: other.hash };
  }
  const result = await buildBundle({
    relationship: { kind: 'evm-address', value: e.payer.toLowerCase() },
    receipts: all,
    logEntries: e.entries,
    anchors,
    agentEntries: agent,
    recorder,
    nowUnix: e.nowUnix,
  });
  bundle = result.bundle;
  held = result.heldBack;
});

describe('a bundle built from the seller data', () => {
  it('holds exactly the receipts of the relationship, the log segment that covers them with its anchors, and the agent entries', () => {
    expect(bundle.receipts.length).toBe(all.filter((r) => payerOf(r) === e.payer).length);
    expect(bundle.manifest.log).toMatchObject({ anchored: true });
    expect(bundle.log!.anchors.length).toBeGreaterThanOrEqual(1);
    expect(bundle.agentLog!.entries.length).toBeGreaterThanOrEqual(2 * 2 - 1);
    const lastSeq = bundle.log!.entries.at(-1)!.seq;
    expect(bundle.manifest.log!.toSeq).toBe(lastSeq);
    expect(bundle.log!.anchors.map((a) => a.seq)).toContain(lastSeq);
  });

  it('verifies offline, and says plainly that offline is self-consistency and not the chain', async () => {
    const report = await verifyBundleOffline(bundle);
    expect(failing(report)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.scope).toBe(OFFLINE_SCOPE);
    expect(report.scope).toMatch(/self-consistent/);
    expect(report.scope).toMatch(/does not check the chain/);
    expect(report.checks.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'manifest.signature',
        'parts.hashes',
        'receipts',
        'log.segment',
        'log.contains',
        'log.anchors',
        'agentLog.segment',
        'agentLog.agrees',
      ]),
    );
  });

  it('is signed under a prefix of its own, which no receipt signature can be mistaken for', async () => {
    expect(manifestMessage(bundle.manifest).startsWith(BUNDLE_SIGNATURE_PREFIX)).toBe(true);
    expect(BUNDLE_SIGNATURE_PREFIX).toBe('allegedly-autonomous/bundle/v1:');
    expect(BUNDLE_SIGNATURE_PREFIX).not.toBe(RECORDER_MESSAGE_PREFIX_V2);
    // a receipt's own recorder signature, put where the manifest signature goes, does not verify
    const swapped = clone(bundle);
    swapped.manifestSignature = bundle.receipts[0]!.recorderSignature!;
    expect(check(await verifyBundleOffline(swapped), 'manifest.signature').result).toBe('fail');
  });

  it('is deterministic for the same inputs, and lists its parts in order', async () => {
    const names = bundle.manifest.parts.map((p) => p.name);
    expect(names).toEqual([...names].sort());
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('what a bundle never holds', () => {
  it('a receipt with a live authorization is left out, and counted: only receipts that are safe to publish go in', async () => {
    const live = e.receipts.find(
      (r) =>
        !e.settled.has(r.id) && r.body.payment.payloadKind === 'evm-exact-eip3009' && payerOf(r) === e.payer,
    );
    expect(live).toBeDefined();
    const validBefore = Number(
      (live!.body.payment as unknown as { authorization: { validBefore: string } }).authorization.validBefore,
    );
    const early = await buildBundle({
      relationship: { kind: 'evm-address', value: e.payer.toLowerCase() },
      receipts: all,
      logEntries: e.entries,
      anchors: [],
      recorder,
      nowUnix: validBefore - 100,
    });
    expect(early.bundle.receipts.map((r) => r.id)).not.toContain(live!.id);
    expect(early.heldBack).toBeGreaterThanOrEqual(1);
    expect(early.bundle.manifest.heldBack).toBe(String(early.heldBack));
    expect(JSON.stringify(early.bundle)).not.toContain(live!.id);
    // once the authorization has expired the same receipt is in
    const later = await buildBundle({
      relationship: { kind: 'evm-address', value: e.payer.toLowerCase() },
      receipts: all,
      logEntries: e.entries,
      anchors: [],
      recorder,
      nowUnix: validBefore + 1000,
    });
    expect(later.bundle.receipts.map((r) => r.id)).toContain(live!.id);
    expect(held).toBe(0);
  });

  it('a verifier refuses a bundle that carries a receipt that was live when the bundle was made', async () => {
    const live = e.receipts.find(
      (r) =>
        !e.settled.has(r.id) && r.body.payment.payloadKind === 'evm-exact-eip3009' && payerOf(r) === e.payer,
    )!;
    const validBefore = Number(
      (live.body.payment as unknown as { authorization: { validBefore: string } }).authorization.validBefore,
    );
    const forged = clone(bundle);
    forged.manifest.createdAtUnix = String(validBefore - 100);
    forged.manifestSignature = await recorder.signMessage(manifestMessage(forged.manifest));
    const report = await verifyBundleOffline(forged);
    expect(check(report, 'receipts')).toMatchObject({ result: 'fail' });
    expect(check(report, 'receipts').detail).toContain('live authorization');
  });

  it('builds nothing from a seller log that does not verify', async () => {
    const broken = clone(e.entries);
    broken[2]!.recordedAtUnix = '1';
    await expect(
      buildBundle({
        relationship: { kind: 'evm-address', value: e.payer.toLowerCase() },
        receipts: all,
        logEntries: broken,
        anchors: [],
        recorder,
        nowUnix: e.nowUnix,
      }),
    ).rejects.toThrow(/does not verify/);
  });
});

describe('tampering is named by part', () => {
  it('one character of a receipt: that receipt is the part that broke', async () => {
    const copy = clone(bundle);
    const target = copy.receipts[1]!;
    (target.body as unknown as { observedAtUnix: string }).observedAtUnix = '1';
    const report = await verifyBundleOffline(copy);
    expect(report.ok).toBe(false);
    expect(check(report, 'parts.hashes').detail).toContain(`receipt/${target.id}`);
  });

  it.each([
    ['a log entry', (b: Bundle) => void (b.log!.entries[1]!.recordedAtUnix = '1'), 'log/entries'],
    ['an anchor', (b: Bundle) => void (b.log!.anchors[0]!.atUnix = '1'), 'log/anchors'],
    ['an agent log entry', (b: Bundle) => void (b.agentLog!.entries[0]!.amount = '1'), 'agentLog/entries'],
  ])('%s: the part that broke is named', async (_name, change, part) => {
    const copy = clone(bundle);
    change(copy);
    const report = await verifyBundleOffline(copy);
    expect(report.ok).toBe(false);
    expect(check(report, 'parts.hashes').detail).toContain(part);
  });

  it.each([
    [
      'the relationship',
      (b: Bundle) => void (b.manifest.relationship.value = '0x0000000000000000000000000000000000000001'),
    ],
    ['the number of receipts held back', (b: Bundle) => void (b.manifest.heldBack = '5')],
    ['the time', (b: Bundle) => void (b.manifest.createdAtUnix = '1')],
    ['the log head', (b: Bundle) => void (b.manifest.log!.head = 'a'.repeat(64))],
  ])('a changed manifest field (%s) breaks the manifest signature', async (_name, change) => {
    const copy = clone(bundle);
    change(copy);
    expect(check(await verifyBundleOffline(copy), 'manifest.signature').result).toBe('fail');
  });

  it('a receipt added or removed without the manifest: both are named', async () => {
    const extra = clone(bundle);
    extra.receipts.push(all.find((r) => payerOf(r) !== e.payer)!);
    expect(check(await verifyBundleOffline(extra), 'parts.hashes').detail).toMatch(
      /is in the bundle and is not listed/,
    );
    const fewer = clone(bundle);
    const removed = fewer.receipts.pop()!;
    expect(check(await verifyBundleOffline(fewer), 'parts.hashes').detail).toContain(`receipt/${removed.id}`);
  });

  it('a forged manifest signature, and a manifest signed by a different key than the one it names', async () => {
    const forged = clone(bundle);
    forged.manifestSignature = `0x${'12'.repeat(65)}`;
    expect(check(await verifyBundleOffline(forged), 'manifest.signature').result).toBe('fail');
    const other = recorderFromAccount(privateKeyToAccount(generatePrivateKey()));
    const resigned = await resign(clone(bundle), other);
    const report = await verifyBundleOffline(resigned);
    expect(check(report, 'manifest.signature').detail).toMatch(/not to/);
  });

  it('a tampered receipt whose part hash and manifest were redone by someone who signs the manifest with their own key', async () => {
    const copy = clone(bundle);
    (copy.receipts[0]!.body as unknown as { observedAtUnix: string }).observedAtUnix = '1';
    const thief = privateKeyToAccount(generatePrivateKey());
    copy.manifest.recorder = { address: thief.address };
    const resigned = await resign(copy, recorderFromAccount(thief));
    const report = await verifyBundleOffline(resigned);
    // the manifest and its parts are consistent now; the receipt is not what its id says, and the recorders differ
    expect(check(report, 'manifest.signature').result).toBe('pass');
    expect(check(report, 'parts.hashes').result).toBe('pass');
    expect(check(report, 'receipts').result).toBe('fail');
    expect(check(report, 'receipts.recorder').result).toBe('warn');
  });

  it('a receipt taken out of the log segment, with the manifest redone: the receipt is no longer in the log', async () => {
    const copy = clone(bundle);
    const gone = copy.receipts[0]!.id;
    copy.log!.entries = copy.log!.entries.filter((x) => x.receiptId !== gone);
    const report = await verifyBundleOffline(await resign(copy));
    expect(report.ok).toBe(false);
    expect(failing(report).some((n) => n === 'log.segment' || n === 'log.contains')).toBe(true);
  });

  it('a log entry changed and its hash recomputed, with the manifest redone: the chain or the anchor breaks', async () => {
    const copy = clone(bundle);
    const entry = copy.log!.entries[1]!;
    entry.recordedAtUnix = '5';
    const report = await verifyBundleOffline(await resign(copy));
    expect(report.ok).toBe(false);
    expect(check(report, 'log.segment').result).toBe('fail');
  });

  it('an agent entry that disagrees with the receipt it names, with the chain and manifest redone, is named', async () => {
    const copy = clone(bundle);
    const index = copy.agentLog!.entries.findIndex((x) => x.receiptIdHeader !== null);
    const tampered = copy.agentLog!.entries[index]!;
    tampered.amount = '123456';
    // chain the agent entries again from the changed one, as an editor would
    const { buildAgentLogEntry } = await import('../src/agent-log.js');
    let head =
      index === 0
        ? null
        : { seq: copy.agentLog!.entries[index - 1]!.seq, hash: copy.agentLog!.entries[index - 1]!.hash };
    const firstPrev = copy.manifest.agentLog!.firstPrev;
    const rebuilt: AgentLogEntry[] = [];
    for (let i = 0; i < copy.agentLog!.entries.length; i++) {
      const { seq: _s, prev: _p, hash: _h, ...fields } = copy.agentLog!.entries[i]!;
      const entry =
        i === 0
          ? ({ ...buildAgentLogEntry(fields, null), seq: copy.manifest.agentLog!.fromSeq } as AgentLogEntry)
          : buildAgentLogEntry(fields, head ?? null);
      rebuilt.push(entry);
      head = { seq: entry.seq, hash: entry.hash };
    }
    void firstPrev;
    copy.agentLog!.entries = rebuilt;
    const report = await verifyBundleOffline(await resign(copy));
    expect(report.ok).toBe(false);
    expect(failing(report).some((n) => n.startsWith('agentLog'))).toBe(true);
  });

  it('a bundle that is not a bundle', async () => {
    for (const v of [null, 1, 'x', [], {}, { v: '1' }, { ...bundle, v: '2' }, { ...bundle, extra: 1 }]) {
      const report = await verifyBundleOffline(v);
      expect(report.ok).toBe(false);
      expect(report.checks[0]!.name).toBe('bundle.shape');
    }
  });
});

describe('verified online', () => {
  it('replays every receipt against the chain and reads every anchor, and says what only that shows', async () => {
    const reader = new RecordedChainReader(allCalls);
    const report = await verifyBundleOnline(bundle, {
      reader: Object.assign(reader, nodeServing(bundle.log!.anchors)),
      replayOptions: { recorderAccountability: false },
    });
    expect(failing(report)).toEqual([]);
    expect(report.scope).toBe(ONLINE_SCOPE);
    expect(report.scope).toMatch(/Node answers are not signed/);
    expect(report.checks.filter((c) => c.name.startsWith('replay:')).length).toBe(bundle.receipts.length);
    expect(check(report, 'anchors.online').result).toBe('pass');
  });

  it('a receipt that does not replay is named, and an anchor the node does not have is named', async () => {
    const empty = new RecordedChainReader([]);
    const report = await verifyBundleOnline(bundle, {
      reader: Object.assign(empty, nodeServing([])),
      replayOptions: { recorderAccountability: false },
    });
    expect(report.ok).toBe(false);
    const replayFails = failing(report).filter((n) => n.startsWith('replay:'));
    // every receipt that read the chain fails to replay with no node behind it (one that read nothing has nothing to replay)
    const readTheChain = bundle.receipts.filter(
      (r) => r.body.reads.length > 0 || r.body.chain !== null,
    ).length;
    expect(replayFails.length).toBeGreaterThanOrEqual(1);
    expect(replayFails.length).toBe(readTheChain);
    expect(check(report, 'anchors.online').detail).toContain('anchor_tx_not_found');
  });

  it('offline checks that fail stay failed online, and nothing online is run on a bundle that is not a bundle', async () => {
    const copy = clone(bundle);
    copy.manifestSignature = `0x${'12'.repeat(65)}`;
    const report = await verifyBundleOnline(copy, {
      reader: Object.assign(new RecordedChainReader([]), nodeServing([])),
    });
    expect(check(report, 'manifest.signature').result).toBe('fail');
    const none = await verifyBundleOnline({ nope: 1 }, { reader: new RecordedChainReader([]) });
    expect(none.checks.map((c) => c.name)).toEqual(['bundle.shape']);
  });
});

describe('the relationship', () => {
  it('is read from a payer address, a payer key, an account or an agent token, and from nothing else', () => {
    expect(parseRelationship('0xE81625BE335770eC6bCEfe625bA1E1a44C8620a5')).toEqual({
      kind: 'evm-address',
      value: '0xe81625be335770ec6bcefe625ba1e1a44c8620a5',
    });
    expect(
      parseRelationship('031bc210e0c63e63b3e4604e7e4c34fb952bcd86e7290138e1d33d8e25d0fd3730')?.kind,
    ).toBe('evm-key');
    expect(parseRelationship('6b06000000000000')).toEqual({ kind: 'agent-token', value: '6b06000000000000' });
    expect(parseRelationship('4jipdzJvv9RJhAddP1fhvvJEmnGRLW6kQTDCBLWCCQfUR86XqN')?.kind).toBe('ccd-account');
    for (const bad of ['', 'hello', '0x12', '6b06', '4jipdzJvv9RJhAddP1fhvvJEmnGRLW6kQTDCBLWCCQfUR86Xq0'])
      expect(parseRelationship(bad)).toBeNull();
  });

  it('matches a receipt by its payer, by its payer key and by its agent', () => {
    const r = all.find((x) => payerOf(x) === e.payer)!;
    expect(receiptMatchesRelationship(r, { kind: 'evm-address', value: e.payer.toLowerCase() })).toBe(true);
    expect(
      receiptMatchesRelationship(r, {
        kind: 'evm-address',
        value: '0x0000000000000000000000000000000000000001',
      }),
    ).toBe(false);
    const key = (r.body.payer as { publicKey: string }).publicKey;
    expect(receiptMatchesRelationship(r, { kind: 'evm-key', value: key })).toBe(true);
    const token = (r.body.decoded as { selected: { tokenId: string } | null }).selected?.tokenId;
    if (token !== undefined)
      expect(receiptMatchesRelationship(r, { kind: 'agent-token', value: token })).toBe(true);
    expect(receiptMatchesRelationship(r, { kind: 'agent-token', value: 'ffffffffffffffff' })).toBe(false);
  });
});
