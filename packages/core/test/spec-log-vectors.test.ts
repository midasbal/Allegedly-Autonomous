import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyAgentLog } from '../src/agent-log.js';
import { manifestMessage, verifyBundleOffline, type Bundle } from '../src/bundle.js';
import { bytesToHex, hexToBytes } from '../src/bytes.js';
import { chainEntryHash } from '../src/hash-chain.js';
import {
  decodeLogAnchor,
  encodeLogAnchor,
  verifyAnchorsOffline,
  verifyReceiptLog,
  type ReceiptLogEntry,
} from '../src/receipt-log.js';
import {
  SPEC_DIR,
  schemaErrorsAgentEntry,
  schemaErrorsAnchor,
  schemaErrorsAnchorData,
  schemaErrorsBundle,
  schemaErrorsLogEntry,
} from './support/schema.js';

// The vectors of the evidence formats, and their JSON Schemas. The independent Python verifier (spec/verify_log_vectors.py) reads the
// same files: both must agree with the files, and the files with the schemas.
interface LogDoc {
  genesisPrev: string;
  logs: {
    name: string;
    entries: unknown[];
    expect: Record<string, unknown>;
    segment?: { firstPrev: string; firstSeq: string };
  }[];
  anchorCases: {
    name: string;
    log: string;
    anchors: unknown[];
    expect: { index: number; reason: string } | null;
  }[];
  anchorData: {
    name: string;
    claim?: { seller: string; seq: string; head: string };
    hex: string;
    valid: boolean;
  }[];
  agentLogs: { name: string; entries: unknown[]; expect: Record<string, unknown> }[];
  anchor: { bytes: number; registerDataLimitBytes: number };
}
interface BundleDoc {
  signaturePrefix: string;
  vectors: {
    name: string;
    signedMessage: string;
    bundle: Bundle;
    expectFailing: string[];
    detailContains?: { check: string; text: string };
  }[];
}
const read = <T>(file: string): T =>
  JSON.parse(readFileSync(resolve(SPEC_DIR, 'vectors', file), 'utf8')) as T;
const logDoc = read<LogDoc>('receipt-log-v1.vectors.json');
const bundleDoc = read<BundleDoc>('bundle-v1.vectors.json');
const expectOf = (result: ReturnType<typeof verifyReceiptLog>) =>
  result.ok
    ? { ok: true, count: result.count, head: result.head }
    : { ok: false, index: result.break.index, seq: result.break.seq, reason: result.break.reason };

describe('receipt log vectors', () => {
  it.each(logDoc.logs.map((v) => [v.name, v] as const))(
    '%s: the first entry that breaks, or the head, is what the vector says',
    (_name, v) => {
      const options = v.segment
        ? { segment: true, firstPrev: v.segment.firstPrev, firstSeq: v.segment.firstSeq }
        : {};
      expect(expectOf(verifyReceiptLog(v.entries, options))).toEqual(v.expect);
    },
  );

  it('the valid log: every entry validates against the schema, and its hash is the canonical hash of the entry without the hash', () => {
    const valid = logDoc.logs.find((l) => l.name === 'valid')!.entries as ReceiptLogEntry[];
    expect(valid.length).toBeGreaterThan(8);
    expect(valid[0]!.prev).toBe(logDoc.genesisPrev);
    for (const e of valid) {
      expect(schemaErrorsLogEntry(e)).toEqual([]);
      expect(chainEntryHash(e as unknown as Record<string, unknown>)).toBe(e.hash);
    }
  });

  it('the schema refuses every entry the vectors call malformed', () => {
    for (const name of ['malformed-receipt-id', 'number-for-seq', 'extra-field']) {
      const bad = logDoc.logs.find((l) => l.name === name)!;
      expect(bad.entries.some((e) => schemaErrorsLogEntry(e).length > 0)).toBe(true);
    }
    for (const entry of [
      {},
      null,
      'x',
      {
        seq: '0',
        kind: 'receipt',
        receiptId: 'a'.repeat(64),
        recordedAtUnix: '1',
        prev: 'b'.repeat(64),
        hash: 'c'.repeat(64),
      },
    ])
      expect(schemaErrorsLogEntry(entry).length).toBeGreaterThan(0);
  });

  it.each(logDoc.anchorCases.map((v) => [v.name, v] as const))('anchors %s', (_name, v) => {
    const target = logDoc.logs.find((l) => l.name === v.log)!.entries as ReceiptLogEntry[];
    const got = verifyAnchorsOffline(target, v.anchors);
    expect(got === null ? null : { index: got.index, reason: got.reason }).toEqual(v.expect);
    if (v.expect === null) for (const a of v.anchors) expect(schemaErrorsAnchor(a)).toEqual([]);
  });

  it.each(logDoc.anchorData.map((v) => [v.name, v] as const))('anchor data %s', (_name, v) => {
    const bytes = hexToBytes(v.hex);
    if (v.valid) {
      expect(bytes.length).toBe(logDoc.anchor.bytes);
      expect(bytes.length).toBeLessThan(logDoc.anchor.registerDataLimitBytes);
      expect(decodeLogAnchor(bytes)).toEqual(v.claim);
      expect(bytesToHex(encodeLogAnchor(v.claim!))).toBe(v.hex);
      expect(schemaErrorsAnchorData(v.hex)).toEqual([]);
    } else {
      expect(decodeLogAnchor(bytes)).toBeNull();
    }
  });

  it.each(logDoc.agentLogs.map((v) => [v.name, v] as const))('agent log %s', (_name, v) => {
    expect(expectOf(verifyAgentLog(v.entries))).toEqual(v.expect);
    if (v.name === 'valid') for (const e of v.entries) expect(schemaErrorsAgentEntry(e)).toEqual([]);
    if (v.name === 'unknown-outcome') expect(schemaErrorsAgentEntry(v.entries[0]).length).toBeGreaterThan(0);
  });
});

describe('bundle vectors', () => {
  it.each(bundleDoc.vectors.map((v) => [v.name, v] as const))(
    '%s: the offline checks that fail are the ones the vector says, and the manifest message is the one signed',
    async (_name, v) => {
      const report = await verifyBundleOffline(v.bundle);
      expect(report.checks.filter((c) => c.result === 'fail').map((c) => c.name)).toEqual(v.expectFailing);
      if (v.detailContains)
        expect(report.checks.find((c) => c.name === v.detailContains!.check)!.detail).toContain(
          v.detailContains.text,
        );
      // the string the vector says the signature is over is the one the implementation computes, unless the manifest was edited
      const unedited = !v.expectFailing.includes('manifest.signature');
      expect(manifestMessage(v.bundle.manifest) === v.signedMessage).toBe(unedited);
      expect(v.signedMessage.startsWith(bundleDoc.signaturePrefix)).toBe(true);
    },
  );

  it('the clean bundle validates against the schema, and so does every tampered one that is still a bundle', () => {
    for (const v of bundleDoc.vectors) expect(schemaErrorsBundle(v.bundle)).toEqual([]);
  });

  it('the schema refuses what is not a bundle', () => {
    const valid = bundleDoc.vectors[0]!.bundle;
    for (const bad of [
      {},
      null,
      { ...valid, v: '2' },
      { ...valid, extra: 1 },
      { ...valid, manifestSignature: '0x12' },
      { ...valid, manifest: { ...valid.manifest, parts: [{ name: 'receipt/x', sha256: 'a'.repeat(64) }] } },
    ])
      expect(schemaErrorsBundle(bad).length).toBeGreaterThan(0);
  });
});
