// Test support: the chain a test server sees. The MCP server under test is the real one; only its chain reader and its card fetcher
// are replaced, by recorded reads (from the live testnet) or by the constructed worlds the core tests use.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import {
  ChainReadError,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
  type CardFetcher,
  type ChainReader,
} from '@allegedly-autonomous/core';
import { newWorld, nativeReader } from '../../../core/test/support/native-world.js';
import { RecordedChainReader, type RecordedCall } from '../../../core/test/support/recorded-reader.js';
import type { ToolDeps } from '../../src/tools.js';

const here = fileURLToPath(new URL('.', import.meta.url));
export const CORE_TEST = resolve(here, '../../../core/test');
export const FIXTURES = resolve(CORE_TEST, 'fixtures');
export const readFixture = <T>(path: string): T =>
  JSON.parse(readFileSync(resolve(FIXTURES, path), 'utf8')) as T;

/** The real modules of the two registries, so a constructed world is "trusted" the way the live registries are. */
const CIS8_MODULE = '3236c12fade1b559935906df2e0e43a372234eac5d40599d6e6cb12cdd6b9afd';
const CIS8004_MODULE = '0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb';

export interface Patches {
  /** Replaces the revocation reason in every decoded agent record. */
  revocationReason?: string;
  /** Replaces the agent_uri and metadata_hash in the decoded agentOf answer. */
  agentUri?: string | null;
  metadataHashHex?: string | null;
}

/** Wraps a reader so that the decoded agent records carry text a registry owner or an agent could have written. */
export function patched(inner: ChainReader, patches: Patches): ChainReader {
  return {
    genesisHash: () => inner.genesisHash(),
    finalizedBlock: () => inner.finalizedBlock(),
    blockInfo: (hash) =>
      inner
        .blockInfo(hash)
        .catch(() => ({ hash, height: '1', slotTime: '2026-12-03T00:00:00.000Z', finalized: true })),
    moduleRefAt: (c, b) => inner.moduleRefAt(c, b),
    encodeParameter: (a) => inner.encodeParameter(a),
    invoke: (a) => inner.invoke(a),
    decodeReturn: async (a) => {
      const decoded = await inner.decodeReturn(a);
      if (a.entrypoint !== 'agentOf' && a.entrypoint !== 'agentByExternalReference') return decoded;
      const copy = structuredClone(decoded) as { Some?: Record<string, unknown>[] } | null;
      const record = copy?.Some?.[0];
      if (record === undefined) return decoded;
      if (patches.revocationReason !== undefined)
        record['revocation_reason'] = { Some: [patches.revocationReason] };
      if (a.entrypoint === 'agentOf') {
        if (patches.agentUri !== undefined)
          record['agent_uri'] = patches.agentUri === null ? { None: [] } : { Some: [patches.agentUri] };
        if (patches.metadataHashHex !== undefined)
          record['metadata_hash'] =
            patches.metadataHashHex === null
              ? { None: [] }
              : { Some: [(patches.metadataHashHex.match(/../g) ?? []).map((h) => String(parseInt(h, 16)))] };
      }
      return copy;
    },
  };
}

export interface RecordedCaseFile {
  name: string;
  nowUnix: number;
  requirements: unknown;
  paymentPayload: unknown;
  policy: unknown;
  calls: RecordedCall[];
}
export const loadCaseNs = (name: string): RecordedCaseFile =>
  readFixture<RecordedCaseFile>(`recorded-ns/${name}.json`);

export interface AgentFixture {
  registry: {
    keyRegistry: { index: string; subindex: string };
    agentRegistry: { index: string; subindex: string };
  };
  token: string;
  block: { hash: string; height: string };
  calls: RecordedCall[];
}
export const loadAgentFixture = (): AgentFixture =>
  readFixture<AgentFixture>('agent-ext/testnet-agent-0.json');

/** A reader of a chain that cannot be reached. */
export const unreachable = (): ChainReader => {
  const fail = (): never => {
    throw new ChainReadError('network', 'no node in this test');
  };
  return {
    genesisHash: fail,
    finalizedBlock: fail,
    blockInfo: fail,
    moduleRefAt: fail,
    encodeParameter: fail,
    invoke: fail,
    decodeReturn: fail,
  } as unknown as ChainReader;
};

// The constructed payee world: a seller whose key and agent are on a chain that holds the real testnet registries' indexes.
export const SELLER_TOKEN = '9a06000000000000';
export const PAYEE_NETWORK = 'eip155:84532';
// a fixed throwaway key (the well-known first development key of Hardhat, worth nothing): the test process and the server child
// process must both build the same seller
const sellerEvm = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
export const SELLER_ADDRESS = sellerEvm.address;
export const SELLER_KEY = bytesToHex(compressPublicKey(hexToBytes(sellerEvm.publicKey)));
export const OWNER_ACCOUNT = '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C';

export const payeeWorld = () =>
  newWorld({
    agents: {
      [SELLER_TOKEN]: {
        owner: OWNER_ACCOUNT,
        wallet: null,
        externalKey: { namespace: PAYEE_NETWORK, publicKey: SELLER_KEY },
      },
    },
    evmKeys: { [`${PAYEE_NETWORK}|${SELLER_KEY}`]: { owner: OWNER_ACCOUNT } },
  });

/** What a test server is told, as JSON in its arguments. */
export interface Scenario {
  /** `recorded:<case>`, `agent`, `payee`, `receipt:<fixture path>` or `none`. */
  kind: string;
  patches?: Patches;
  /** The card a card fetch serves (base64 of the raw bytes). Absent: the fetch fails. */
  cardBase64?: string;
  /** A short deadline for a tool call, in milliseconds, so a test need not wait for the real one. */
  deadlineMs?: number;
}

export function depsFor(scenario: Scenario): ToolDeps {
  const patches = scenario.patches ?? {};
  let reader: ChainReader;
  const colon = scenario.kind.indexOf(':');
  const kind = colon < 0 ? scenario.kind : scenario.kind.slice(0, colon);
  const arg = colon < 0 ? undefined : scenario.kind.slice(colon + 1);
  if (kind === 'recorded') reader = patched(new RecordedChainReader(loadCaseNs(arg!).calls), patches);
  else if (kind === 'receipt')
    reader = new RecordedChainReader(readFixture<{ calls: RecordedCall[] }>(arg!).calls);
  else if (kind === 'agent') reader = patched(new RecordedChainReader(loadAgentFixture().calls), patches);
  else if (kind === 'payee') {
    const built = nativeReader(payeeWorld());
    // the constructed world reports one module for both registries: report the real ones, so the trusted set holds them
    reader = {
      genesisHash: () => built.genesisHash(),
      finalizedBlock: () => built.finalizedBlock(),
      blockInfo: (h) => built.blockInfo(h),
      encodeParameter: (a) => built.encodeParameter(a),
      invoke: (a) => built.invoke(a),
      decodeReturn: (a) => built.decodeReturn(a),
      moduleRefAt: (c) => Promise.resolve(c.index === '12801' ? CIS8_MODULE : CIS8004_MODULE),
    };
  } else if (kind === 'slow') {
    // a node that answers after a while: used to hold tool calls in flight
    const later = <T>(): Promise<T> =>
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new ChainReadError('network', 'slow node')), 1500),
      );
    reader = {
      genesisHash: later,
      finalizedBlock: later,
      blockInfo: later,
      moduleRefAt: later,
      encodeParameter: later,
      invoke: later,
      decodeReturn: later,
    } as unknown as ChainReader;
  } else if (kind === 'throws-timeout') {
    // a reader that fails with a plain Error whose message is "timeout": it is NOT the server's own timeout and must not be told as one
    const boom = (): never => {
      throw new Error('timeout');
    };
    reader = {
      genesisHash: boom,
      finalizedBlock: boom,
      blockInfo: boom,
      moduleRefAt: boom,
      encodeParameter: boom,
      invoke: boom,
      decodeReturn: boom,
    } as unknown as ChainReader;
  } else reader = unreachable();
  const card = scenario.cardBase64;
  const fetchCard: CardFetcher = (url) =>
    Promise.resolve(
      card === undefined
        ? { ok: false, error: 'network', detail: 'no card in this test' }
        : { ok: true, bytes: Buffer.from(card, 'base64'), finalUrl: url, redirects: 0 },
    );
  return { reader: () => reader, fetchCard, nowUnix: () => 1_796_300_000 };
}
