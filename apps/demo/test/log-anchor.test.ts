import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ANCHOR_BYTES,
  REGISTER_DATA_MAX_BYTES,
  bytesToHex,
  encodeLogAnchor,
  parseJsonLines,
  type AnchorClaim,
  type ReceiptLogEntry,
} from '@allegedly-autonomous/core';
import { openReceiptLog } from '@allegedly-autonomous/gate';
import { readSellerConfig } from '../src/config.js';
import { anchorHead, createAnchorScheduler, lastAnchoredSeq, type AnchorSender } from '../src/log-anchor.js';

// Anchoring the log head: what the seller sends to Concordium, what it writes down, and when it does neither.
const SELLER = '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C';
const HEAD = { seq: '12', hash: 'ab'.repeat(32) };
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-anchor-'));
  dirs.push(dir);
  return dir;
};

/** A sender that records what it is asked to send, and answers like a node that finalized it. */
function fakeSender(
  over: { fail?: boolean } = {},
): AnchorSender & { sent: AnchorClaim[]; dry: AnchorClaim[] } {
  const sent: AnchorClaim[] = [];
  const dry: AnchorClaim[] = [];
  return {
    address: SELLER,
    sent,
    dry,
    send: async (claim, options) => {
      const dataHex = bytesToHex(encodeLogAnchor(claim));
      if (options?.dryRun === true) {
        dry.push(claim);
        return { dataHex, sent: null };
      }
      if (over.fail === true) throw new Error('the node is down');
      sent.push(claim);
      return { dataHex, sent: { txHash: `${sent.length}`.padStart(64, '0'), block: 'e'.repeat(64) } };
    },
  };
}
const lines = (path: string): unknown[] => {
  const parsed = parseJsonLines(readFileSync(path, 'utf8'));
  if (!parsed.ok) throw new Error('not JSON');
  return parsed.values;
};

describe('anchoring the head of the log', () => {
  it('sends the seller, the seq and the head, and writes the anchor down once it is finalized', async () => {
    const file = join(tmp(), 'log-anchors.jsonl');
    const sender = fakeSender();
    const outcome = await anchorHead({ head: HEAD, anchorsFile: file, sender, now: () => 1_700_000_000_000 });
    expect(sender.sent).toEqual([{ seller: SELLER, seq: '12', head: HEAD.hash }]);
    expect(typeof outcome === 'object' && outcome.record).toEqual({
      txHash: '1'.padStart(64, '0'),
      block: 'e'.repeat(64),
      seq: '12',
      head: HEAD.hash,
      seller: SELLER,
      atUnix: '1700000000',
    });
    expect(lines(file)).toHaveLength(1);
  });

  it('carries 81 bytes, well inside the 256 a register-data transaction may', async () => {
    const outcome = await anchorHead({
      head: HEAD,
      anchorsFile: join(tmp(), 'a.jsonl'),
      sender: fakeSender(),
    });
    expect(typeof outcome === 'object' && outcome.dataHex.length / 2).toBe(ANCHOR_BYTES);
    expect(ANCHOR_BYTES).toBe(81);
    expect(REGISTER_DATA_MAX_BYTES).toBe(256);
  });

  it('a dry run builds and signs and sends nothing, and writes nothing', async () => {
    const file = join(tmp(), 'log-anchors.jsonl');
    const sender = fakeSender();
    const outcome = await anchorHead({ head: HEAD, anchorsFile: file, sender, dryRun: true });
    expect(sender.sent).toEqual([]);
    expect(sender.dry).toHaveLength(1);
    expect(typeof outcome === 'object' && outcome.record).toBeNull();
    expect(() => readFileSync(file)).toThrow();
  });

  it('does not anchor an empty log, nor a head that is already anchored, nor a head older than the last anchor', async () => {
    const file = join(tmp(), 'log-anchors.jsonl');
    const sender = fakeSender();
    expect(await anchorHead({ head: null, anchorsFile: file, sender })).toBe('empty_log');
    expect(await anchorHead({ head: HEAD, anchorsFile: file, sender, lastAnchoredSeq: '12' })).toBe(
      'already_anchored',
    );
    expect(await anchorHead({ head: HEAD, anchorsFile: file, sender, lastAnchoredSeq: '40' })).toBe(
      'already_anchored',
    );
    expect(sender.sent).toEqual([]);
    expect(await anchorHead({ head: HEAD, anchorsFile: file, sender, lastAnchoredSeq: '11' })).not.toBe(
      'already_anchored',
    );
    expect(sender.sent).toHaveLength(1);
  });

  it('writes nothing down when the transaction did not finalize', async () => {
    const file = join(tmp(), 'log-anchors.jsonl');
    await expect(
      anchorHead({ head: HEAD, anchorsFile: file, sender: fakeSender({ fail: true }) }),
    ).rejects.toThrow(/node is down/);
    expect(() => readFileSync(file)).toThrow();
  });

  it('reads the seq of the last anchor from the anchors file, whatever order it is in, and ignores a line that is not an anchor', () => {
    const anchor = (seq: string) => ({
      txHash: 'a'.repeat(64),
      block: 'b'.repeat(64),
      seq,
      head: 'c'.repeat(64),
      seller: SELLER,
      atUnix: '1',
    });
    expect(lastAnchoredSeq([])).toBeUndefined();
    expect(lastAnchoredSeq([anchor('3'), anchor('9'), anchor('5'), { nope: 1 }])).toBe('9');
  });
});

describe('anchoring every N entries', () => {
  async function rig(every: number, over: { fail?: boolean } = {}) {
    const dir = tmp();
    const log = await openReceiptLog(join(dir, 'receipt-log.jsonl'));
    const sender = fakeSender(over);
    const logged: string[] = [];
    const scheduler = createAnchorScheduler({
      every,
      log,
      anchorsFile: join(dir, 'log-anchors.jsonl'),
      sender,
      logger: (level, msg) => void logged.push(`${level}:${msg}`),
    });
    const add = async (i: number): Promise<ReceiptLogEntry> => {
      const entry = await log.append({
        kind: 'receipt',
        receiptId: i.toString(16).padStart(64, '0'),
        recordedAtUnix: String(i),
      });
      scheduler.onEntry(entry);
      return entry;
    };
    return { log, sender, scheduler, add, logged, dir };
  }

  it('anchors at every multiple of N, with the head as it is then, and at no other entry', async () => {
    const r = await rig(3);
    for (let i = 1; i <= 7; i++) {
      await r.add(i);
      await r.scheduler.idle();
    }
    expect(r.sender.sent.map((c) => c.seq)).toEqual(['3', '6']);
    expect(r.sender.sent[1]!.head).toBe(r.log.entries()[5]!.hash);
    expect(r.logged.filter((l) => l === 'info:log_anchored')).toHaveLength(2);
  });

  it('never blocks the log: a slow anchor does not hold up the next entry, and one anchor is sent at a time', async () => {
    const r = await rig(2);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = r.sender.send;
    r.sender.send = async (claim, options) => {
      await gate;
      return original(claim, options);
    };
    await r.add(1);
    await r.add(2); // anchor starts and waits
    await r.add(3);
    await r.add(4); // a second multiple while the first is in flight: not started
    expect(r.log.length).toBe(4);
    release();
    await r.scheduler.idle();
    expect(r.sender.sent.map((c) => c.seq)).toEqual(['2']);
  });

  it('a failed anchor is logged and does not stop the log, and the next multiple tries again', async () => {
    const r = await rig(2, { fail: true });
    await r.add(1);
    await r.add(2);
    await r.scheduler.idle();
    expect(r.logged).toContain('warn:log_anchor_failed');
    await r.add(3);
    expect(r.log.length).toBe(3);
  });
});

describe('the seller settings for the log', () => {
  const base = { AA_SELLER_PAY_TO: '0x000000000000000000000000000000000000dEaD', AA_DATA_DIR: '/tmp/x' };
  it('is off by default, and on by saying so', () => {
    expect(readSellerConfig(base).receiptLog).toBe(false);
    expect(readSellerConfig({ ...base, AA_RECEIPT_LOG: 'on' })).toMatchObject({ receiptLog: true });
    expect(() => readSellerConfig({ ...base, AA_RECEIPT_LOG: 'yes' })).toThrow();
  });

  it('anchoring needs the log, the seller account and its key file, and a positive N', () => {
    const on = { ...base, AA_RECEIPT_LOG: 'on', AA_LOG_ANCHOR_ADDRESS: SELLER, AA_LOG_ANCHOR_KEY_FILE: '/k' };
    expect(readSellerConfig({ ...on, AA_LOG_ANCHOR_EVERY: '5' }).logAnchor).toEqual({
      address: SELLER,
      keyFile: '/k',
      every: 5,
    });
    expect(readSellerConfig(on).logAnchor).toEqual({ address: SELLER, keyFile: '/k' });
    expect(() =>
      readSellerConfig({ ...base, AA_LOG_ANCHOR_ADDRESS: SELLER, AA_LOG_ANCHOR_KEY_FILE: '/k' }),
    ).toThrow(/AA_RECEIPT_LOG=on/);
    expect(() => readSellerConfig({ ...on, AA_LOG_ANCHOR_ADDRESS: 'nope' })).toThrow();
    expect(() => readSellerConfig({ ...on, AA_LOG_ANCHOR_KEY_FILE: '' })).toThrow();
    for (const every of ['0', '-1', 'x', '1.5'])
      expect(() => readSellerConfig({ ...on, AA_LOG_ANCHOR_EVERY: every })).toThrow();
  });
});
