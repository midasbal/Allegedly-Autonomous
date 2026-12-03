import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { generatePrivateKey } from 'viem/accounts';
import type { AgentLogEntry } from '@allegedly-autonomous/core';
import {
  agentEntryFor,
  allCalls,
  anchorAt,
  makeEvidence,
  nodeServing,
  payerOf,
  served,
  settlementOf,
  type Evidence,
} from '../../core/test/support/evidence.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';
import { run } from '../src/index.js';
import { EXIT } from '../src/command.js';
import type { CliContext } from '../src/context.js';

// `allegedly log verify`, `allegedly audit` and `allegedly bundle`, end to end over files, as a person or a dispute would use them.
let e: Evidence;
let anchors: ReturnType<typeof anchorAt>[];
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});
beforeAll(async () => {
  e = await makeEvidence();
  anchors = [anchorAt(e.entries, 4, 1), anchorAt(e.entries, e.entries.length, 2)];
});
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-evidence-'));
  dirs.push(dir);
  return dir;
};
const lines = (values: unknown[]): string => `${values.map((v) => JSON.stringify(v)).join('\n')}\n`;

/** A seller's data directory on disk: the store, the receipt log and the anchors file. */
function sellerData(over: { entries?: unknown[]; anchors?: unknown[] } = {}): string {
  const root = tmp();
  const store = join(root, 'receipts');
  mkdirSync(store);
  const storeLines: unknown[] = [];
  for (const r of e.receipts) {
    storeLines.push({ t: 1_700_000_000, kind: 'receipt', receipt: r });
    if (e.settled.has(r.id))
      storeLines.push({ t: 1_700_000_001, kind: 'settlement', id: r.id, settlement: settlementOf(r) });
  }
  writeFileSync(join(store, 'receipts.jsonl'), lines(storeLines));
  writeFileSync(join(store, 'receipt-log.jsonl'), lines(over.entries ?? e.entries));
  writeFileSync(join(store, 'log-anchors.jsonl'), lines(over.anchors ?? anchors));
  return root;
}

function harness(options: { env?: Record<string, string>; fetch?: typeof fetch; online?: boolean } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    env: options.env ?? {},
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    readText: async (p) => readFileSync(p, 'utf8'),
    writeText: async (p, t, o) => writeFileSync(p, t, { flag: o?.exclusive ? 'wx' : 'w' }),
    now: () => new Date(e.nowUnix * 1000),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    makeReader: () => Object.assign(new RecordedChainReader(allCalls), nodeServing(anchors)),
  };
  return { ctx, out: () => out.join(''), err: () => err.join('') };
}

describe('allegedly log verify', () => {
  it('passes a log, and its anchors, offline and online, and says what it shows and what it does not', async () => {
    const root = sellerData();
    const log = join(root, 'receipts', 'receipt-log.jsonl');
    const file = join(root, 'receipts', 'log-anchors.jsonl');
    const off = harness();
    expect(await run(['log', 'verify', log, '--anchors', file], off.ctx)).toBe(EXIT.ok);
    expect(off.out()).toContain('PASS  log.chain');
    expect(off.out()).toContain('PASS  anchors.offline');
    const on = harness();
    expect(await run(['log', 'verify', log, '--anchors', file, '--online'], on.ctx)).toBe(EXIT.ok);
    expect(on.out()).toContain('PASS  anchors.online');
    expect(on.out()).toContain('result: PASS');
  });

  it('names the first entry that breaks, and exits 1', async () => {
    const root = sellerData();
    const log = join(root, 'receipts', 'receipt-log.jsonl');
    const copy = JSON.parse(JSON.stringify(e.entries)) as typeof e.entries;
    copy[5]!.recordedAtUnix = '1';
    writeFileSync(log, lines(copy));
    const h = harness();
    expect(await run(['log', 'verify', log], h.ctx)).toBe(EXIT.refused);
    expect(h.out()).toContain(`entry ${copy[5]!.seq} is the first that breaks: hash_mismatch`);
    expect(h.out()).toContain('result: FAIL');
  });

  it('names the first anchor that does not match, and does not ask the node about it', async () => {
    const root = sellerData({ anchors: [anchors[0], { ...anchors[1]!, head: 'e'.repeat(64) }] });
    const h = harness();
    const code = await run(
      [
        'log',
        'verify',
        join(root, 'receipts', 'receipt-log.jsonl'),
        '--anchors',
        join(root, 'receipts', 'log-anchors.jsonl'),
        '--online',
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.out()).toContain('anchor 2');
    expect(h.out()).toContain('anchor_head_not_in_log');
    expect(h.out()).toContain('SKIP  anchors.online');
  });

  it('names an anchor the node does not confirm', async () => {
    const root = sellerData();
    const h = harness();
    h.ctx.makeReader = () => Object.assign(new RecordedChainReader([]), nodeServing([anchors[0]!]));
    const code = await run(
      [
        'log',
        'verify',
        join(root, 'receipts', 'receipt-log.jsonl'),
        '--anchors',
        join(root, 'receipts', 'log-anchors.jsonl'),
        '--online',
      ],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.out()).toContain('anchor 2');
    expect(h.out()).toContain('anchor_tx_not_found');
  });

  it('a line that is not JSON is named; usage errors exit 2', async () => {
    const root = tmp();
    const path = join(root, 'log.jsonl');
    writeFileSync(path, `${JSON.stringify(e.entries[0])}\nnot json\n`);
    const h = harness();
    expect(await run(['log', 'verify', path], h.ctx)).toBe(EXIT.refused);
    expect(h.out()).toContain('line 2 is not JSON');
    expect(await run(['log', 'verify'], harness().ctx)).toBe(EXIT.usage);
    expect(await run(['log', 'verify', path, '--online'], harness().ctx)).toBe(EXIT.usage);
  });
});

describe('allegedly audit', () => {
  const sellerFetch = (held: Evidence['receipts']): typeof fetch =>
    (async (input: RequestInfo | URL) => {
      const id = new URL(String(input)).pathname.split('/').pop()!;
      const r = held.find((x) => x.id === id);
      return r === undefined
        ? new Response('{"error":"not_found"}', { status: 404 })
        : new Response(JSON.stringify(served(e, r)), { status: 200 });
    }) as typeof fetch;

  function agentLog(receipts: Evidence['receipts']): string {
    let head: { seq: string; hash: string } | null = null;
    const entries: AgentLogEntry[] = [];
    for (const r of receipts) {
      const entry = agentEntryFor(r, e.settled.has(r.id) ? settlementOf(r).transactionHash : null, head);
      entries.push(entry);
      head = { seq: entry.seq, hash: entry.hash };
    }
    const path = join(tmp(), 'agent-log.jsonl');
    writeFileSync(path, lines(entries));
    return path;
  }
  const settledOnes = () => e.receipts.filter((r) => e.settled.has(r.id) && payerOf(r) !== '').slice(0, 3);

  it('passes when the seller holds a receipt for every payment, online (replayed)', async () => {
    const mine = settledOnes();
    const h = harness({ fetch: sellerFetch(e.receipts) });
    h.ctx.makeReader = () => new RecordedChainReader(allCalls);
    const code = await run(
      [
        'audit',
        '--agent-log',
        agentLog(mine),
        '--seller',
        'http://127.0.0.1:4021',
        '--online',
        '--no-recorder-check',
      ],
      h.ctx,
    );
    expect(h.out()).toContain('result: PASS');
    expect(code).toBe(EXIT.ok);
    expect(h.out()).not.toContain('OMISSION');
  });

  it('flags exactly the payment the seller holds no receipt for, as an omission, and exits 1', async () => {
    const mine = settledOnes();
    expect(mine.length).toBe(3);
    const h = harness({ fetch: sellerFetch(e.receipts.filter((r) => r.id !== mine[1]!.id)) });
    const code = await run(
      ['audit', '--agent-log', agentLog(mine), '--seller', 'http://127.0.0.1:4021'],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    const out = h.out();
    expect(out.match(/OMISSION/g)?.length).toBe(1);
    expect(out).toContain(`receipt ${mine[1]!.id.slice(0, 16)}`);
    expect(out).toContain('counts: ok 2, omission 1');
    expect(out).toContain('result: FAIL');
    expect(out).toContain('offline');
  });

  it('refuses to audit an agent log that does not verify, and says so', async () => {
    const path = agentLog(settledOnes());
    writeFileSync(path, readFileSync(path, 'utf8').replace('"amount":"', '"amount":"9'));
    const h = harness({ fetch: sellerFetch(e.receipts) });
    expect(await run(['audit', '--agent-log', path, '--seller', 'http://127.0.0.1:4021'], h.ctx)).toBe(
      EXIT.refused,
    );
    expect(h.err()).toContain('does not verify');
    expect(h.err()).toContain('Nothing was audited');
  });

  it('does not pass an audit that matched no entry: a seller named by another origin than the agent wrote down audited nothing', async () => {
    const h = harness({ fetch: sellerFetch(e.receipts) });
    const code = await run(
      ['audit', '--agent-log', agentLog(settledOnes()), '--seller', 'http://127.0.0.1:4025'],
      h.ctx,
    );
    expect(code).toBe(EXIT.refused);
    expect(h.out()).toContain('0 of 3 agent entries are for this seller');
    expect(h.out()).toContain('NOTHING WAS AUDITED');
    expect(h.out()).toContain('result: FAIL');
  });

  it('treats a seller it cannot reach as unreachable, and usage errors exit 2', async () => {
    const down = harness({ fetch: (async () => Promise.reject(new Error('refused'))) as typeof fetch });
    expect(
      await run(
        ['audit', '--agent-log', agentLog(settledOnes()), '--seller', 'http://127.0.0.1:4021'],
        down.ctx,
      ),
    ).toBe(EXIT.refused);
    expect(down.out()).toContain('UNREACHABLE');
    expect(await run(['audit', '--seller', 'http://x.test'], harness().ctx)).toBe(EXIT.usage);
    expect(await run(['audit', '--agent-log', 'x', '--seller', 'ftp://x.test'], harness().ctx)).toBe(
      EXIT.usage,
    );
  });
});

describe('allegedly bundle', () => {
  const keyFile = (): { path: string } => {
    const path = join(tmp(), 'recorder.key');
    writeFileSync(path, `${generatePrivateKey()}\n`, { mode: 0o600 });
    return { path };
  };

  it('builds a bundle from a seller data directory, and the bundle verifies offline and online', async () => {
    const root = sellerData();
    const out = join(tmp(), 'bundle.json');
    const h = harness({ env: { AA_RECORDER_KEY_FILE: keyFile().path } });
    expect(await run(['bundle', '--relationship', e.payer, '--seller-data', root, '--out', out], h.ctx)).toBe(
      EXIT.ok,
    );
    expect(h.out()).toContain('manifest signed by');
    expect(h.out()).toContain('covered by an anchor');
    const off = harness();
    expect(await run(['bundle', 'verify', out], off.ctx)).toBe(EXIT.ok);
    expect(off.out()).toContain('result: PASS');
    expect(off.out()).toMatch(/OFFLINE: .*self-consistent/);
    const on = harness();
    on.ctx.makeReader = () => Object.assign(new RecordedChainReader(allCalls), nodeServing(anchors));
    // the test recorder is a throwaway key, bound nowhere: its own accountability is left out of the replay
    const code = await run(['bundle', 'verify', out, '--online', '--no-recorder-check'], on.ctx);
    expect(on.out()).toMatch(/ONLINE: .*Node answers are not signed/);
    expect(code).toBe(EXIT.ok);
  });

  it('a byte changed in a copy of the bundle: offline verify fails and names the part', async () => {
    const root = sellerData();
    const out = join(tmp(), 'bundle.json');
    const h = harness({ env: { AA_RECORDER_KEY_FILE: keyFile().path } });
    await run(['bundle', '--relationship', e.payer, '--seller-data', root, '--out', out], h.ctx);
    const original = readFileSync(out, 'utf8');
    const tampered = join(tmp(), 'tampered.json');
    writeFileSync(
      tampered,
      original.replace(
        /("observedAtUnix": ")(\d)/,
        (_m, a: string, d: string) => `${a}${d === '9' ? '8' : '9'}`,
      ),
    );
    const clean = harness();
    expect(await run(['bundle', 'verify', out], clean.ctx)).toBe(EXIT.ok);
    const bad = harness();
    expect(await run(['bundle', 'verify', tampered], bad.ctx)).toBe(EXIT.refused);
    expect(bad.out()).toMatch(/FAIL\s+parts\.hashes\s+receipt\/[0-9a-f]{64}/);
    expect(bad.out()).toContain('result: FAIL');
  });

  it('refuses to overwrite a file, to sign without a recorder key, and to bundle a seller that keeps no log', async () => {
    const root = sellerData();
    const out = join(tmp(), 'bundle.json');
    const withKey = harness({ env: { AA_RECORDER_KEY_FILE: keyFile().path } });
    expect(
      await run(['bundle', '--relationship', e.payer, '--seller-data', root, '--out', out], withKey.ctx),
    ).toBe(EXIT.ok);
    const again = harness({ env: { AA_RECORDER_KEY_FILE: keyFile().path } });
    expect(
      await run(['bundle', '--relationship', e.payer, '--seller-data', root, '--out', out], again.ctx),
    ).toBe(EXIT.usage);
    const noKey = harness();
    expect(
      await run(
        ['bundle', '--relationship', e.payer, '--seller-data', root, '--out', join(tmp(), 'b.json')],
        noKey.ctx,
      ),
    ).toBe(EXIT.usage);
    const bare = tmp();
    mkdirSync(join(bare, 'receipts'));
    writeFileSync(
      join(bare, 'receipts', 'receipts.jsonl'),
      lines([{ t: 1, kind: 'receipt', receipt: e.receipts[0] }]),
    );
    const noLog = harness({ env: { AA_RECORDER_KEY_FILE: keyFile().path } });
    expect(
      await run(
        ['bundle', '--relationship', e.payer, '--seller-data', bare, '--out', join(tmp(), 'c.json')],
        noLog.ctx,
      ),
    ).toBe(EXIT.usage);
    expect(noLog.err()).toContain('no receipt log');
    expect(
      await run(
        ['bundle', '--relationship', 'nonsense', '--seller-data', root, '--out', join(tmp(), 'd.json')],
        withKey.ctx,
      ),
    ).toBe(EXIT.usage);
  });
});
