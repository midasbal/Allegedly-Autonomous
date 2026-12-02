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
