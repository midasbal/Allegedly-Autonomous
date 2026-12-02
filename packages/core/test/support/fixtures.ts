import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Policy, X402Requirements } from '../../src/types.js';
import type { RecordedCall } from './recorded-reader.js';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = resolve(here, '../fixtures');

/** A case recorded from the live Concordium testnet by scripts/record-fixtures.ts. */
export interface RecordedCase {
  recorded: string;
  name: string;
  expectReason: string;
  expectContext?: string;
  nowUnix: number;
  requirements: X402Requirements;
  paymentPayload: unknown;
  policy: Policy;
  recorderAddress: `0x${string}`;
  calls: RecordedCall[];
}

export function loadRecordedCases(): RecordedCase[] {
  const dir = resolve(FIXTURES_DIR, 'recorded');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== 'base-sepolia-settlement.json')
    .sort()
    .map((f) => JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as RecordedCase);
}

export function loadRecordedCase(name: string): RecordedCase {
  const found = loadRecordedCases().find((c) => c.name === name);
  if (!found) throw new Error(`no recorded case ${name}`);
  return found;
}

/**
 * The recorded cases again, each merged with the reads of eip155:84532 at the same historical block (recorded by
 * scripts/record-recorded-ns.ts; where the key was not bound there, the real empty answer). A gate that accepts the
 * default two namespaces can run over these. The frozen v1 cases above are not changed.
 */
export function loadRecordedCasesNs(): RecordedCase[] {
  const dir = resolve(FIXTURES_DIR, 'recorded-ns');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as RecordedCase);
}

export function loadRecordedCaseNs(name: string): RecordedCase {
  const found = loadRecordedCasesNs().find((c) => c.name === name);
  if (!found) throw new Error(`no recorded case ${name} with both namespaces`);
  return found;
}

/**
 * A case recorded from the live testnet by scripts/record-namespaces.ts: an EVM key resolved under every accepted
 * namespace at one pinned block. These are receipt v2 cases, kept apart from the v1 cases above.
 */
export interface NamespaceCase {
  recorded: string;
  name: string;
  note: string;
  expectReason: string;
  expectMatched: string | null;
  nowUnix: number;
  requirements: X402Requirements;
  paymentPayload: unknown;
  /** The effective policy the case was resolved under, with acceptNamespaces written out. */
  policy: Policy & { acceptNamespaces: string[] };
  payerAddress: string;
  /** The block the reads were pinned at. Absent in a case recorded before this field existed. */
  block?: { hash: string; height: string } | null;
  /** The exact receipt body the live resolution made. Absent in a case recorded before this field existed. */
  body?: import('../../src/types-v2.js').ReceiptBodyV2;
  /** Real reads of other entrypoints at the same block, which a vector can carry. */
  extraReads?: Record<string, unknown>[];
  calls: RecordedCall[];
}

export function loadNamespaceCase(name: string): NamespaceCase {
  return JSON.parse(
    readFileSync(resolve(FIXTURES_DIR, 'namespaces', `${name}.json`), 'utf8'),
  ) as NamespaceCase;
}

export function namespaceCaseNames(): string[] {
  return readdirSync(resolve(FIXTURES_DIR, 'namespaces'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}
