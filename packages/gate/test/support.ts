// Test support for the gate. Nothing here is product code. Chain responses come from the RECORDED fixtures in
// packages/core/test/fixtures, made against the live Concordium testnet.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  DEFAULT_POLICY,
  recorderFromAccount,
  type BlockInfo,
  type ChainReader,
  type DecodeArgs,
  type EncodeArgs,
  type InvokeArgs,
  type Policy,
  type Receipt,
  type Recorder,
} from '@allegedly-autonomous/core';
import {
  loadRecordedCase,
  loadRecordedCaseNs,
  loadRecordedCases,
  loadRecordedCasesNs,
  type RecordedCase,
} from '../../core/test/support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from '../../core/test/support/recorded-reader.js';
import { FileReceiptStore, type GateOptions, AccountabilityGate, type GateEvent } from '../src/index.js';

/** The recorded cases hold reads under the legacy bare namespace only, so tests that build a gate accept just that. */
export const legacyPolicy: Policy = { ...DEFAULT_POLICY, acceptNamespaces: ['eip155'] };

/**
 * Which policy the gate suites run under. "bare" (the default) accepts only the legacy eip155 over the frozen recorded
 * cases. "default" (AA_GATE_NAMESPACES=default) accepts the default two namespaces, eip155:84532 then eip155, over the
 * same cases merged with the reads of eip155:84532 recorded at the same historical blocks. The root vitest config runs
 * the gate and hardening suites in both modes.
 */
export const NAMESPACE_MODE: 'bare' | 'default' =
  process.env['AA_GATE_NAMESPACES'] === 'default' ? 'default' : 'bare';
export const testPolicy: Policy = NAMESPACE_MODE === 'default' ? DEFAULT_POLICY : legacyPolicy;
export const loadCase = (name: string): RecordedCase =>
  NAMESPACE_MODE === 'default' ? loadRecordedCaseNs(name) : loadRecordedCase(name);
export const loadCases = (): RecordedCase[] =>
  NAMESPACE_MODE === 'default' ? loadRecordedCasesNs() : loadRecordedCases();

export const recorderAccount = privateKeyToAccount(generatePrivateKey());
export const recorder: Recorder = recorderFromAccount(recorderAccount);

export function tempDir(): { dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-gate-test-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Counts every call that reaches the chain, so a test can prove that a throttled payment never touched it. */
export class CountingReader implements ChainReader {
  count = 0;
  constructor(private readonly inner: ChainReader) {}
  genesisHash = () => (this.count++, this.inner.genesisHash());
  finalizedBlock = () => (this.count++, this.inner.finalizedBlock());
  blockInfo = (hash: string) => (this.count++, this.inner.blockInfo(hash));
  moduleRefAt = (...args: Parameters<ChainReader['moduleRefAt']>) => (
    this.count++,
    this.inner.moduleRefAt(...args)
  );
  encodeParameter = (args: EncodeArgs) => (this.count++, this.inner.encodeParameter(args));
  invoke = (args: InvokeArgs) => (this.count++, this.inner.invoke(args));
  decodeReturn = (args: DecodeArgs) => (this.count++, this.inner.decodeReturn(args));
}

/**
 * Plays recorded responses, but answers finalizedBlock from a script, one entry per call (the last entry repeats).
 * That is how a test moves the chain forward between verify and settle while every read still returns a response
 * that was recorded at that block.
 */
export class ScriptedReader implements ChainReader {
  private next = 0;
  private readonly inner: RecordedChainReader;
  constructor(
    calls: readonly RecordedCall[],
    private readonly blocks: readonly BlockInfo[],
  ) {
    this.inner = new RecordedChainReader(calls);
  }
  finalizedBlock = async () => this.blocks[Math.min(this.next++, this.blocks.length - 1)]!;
  genesisHash = () => this.inner.genesisHash();
  blockInfo = (hash: string): Promise<BlockInfo> => this.inner.blockInfo(hash);
  moduleRefAt = (...args: Parameters<ChainReader['moduleRefAt']>) => this.inner.moduleRefAt(...args);
  encodeParameter = (args: EncodeArgs) => this.inner.encodeParameter(args);
  invoke = (args: InvokeArgs) => this.inner.invoke(args);
  decodeReturn = (args: DecodeArgs) => this.inner.decodeReturn(args);
}

export const recordedBlock = (c: RecordedCase): BlockInfo =>
  c.calls.find((call) => call.method === 'finalizedBlock')!.result as BlockInfo;

export interface Harness {
  gate: AccountabilityGate;
  store: FileReceiptStore;
  events: GateEvent[];
  dir: string;
  cleanup(): Promise<void>;
}

/** A gate wired to a real file store in a temporary directory, with the clock fixed to a recorded case. */
export async function harness(
  c: RecordedCase,
  options: Partial<Omit<GateOptions, 'store' | 'recorder'>> & { reader?: ChainReader; policy?: Policy } = {},
): Promise<Harness> {
  const temp = tempDir();
  const store = await FileReceiptStore.open({ dir: join(temp.dir, 'data') });
  const events: GateEvent[] = [];
  // In the default "bare" mode the recorded cases hold reads under the legacy namespace only (they predate CAIP-2
  // bindings), so the gate is told to accept just that namespace unless a test says otherwise. In "default" mode the
  // cases carry the eip155:84532 reads too and the gate keeps the default list.
  const policy: Policy = { ...(options.policy ?? DEFAULT_POLICY) };
  if (NAMESPACE_MODE === 'bare') policy.acceptNamespaces ??= ['eip155'];
  const gate = new AccountabilityGate({
    reader: options.reader ?? new RecordedChainReader(c.calls),
    recorder,
    store,
    now: () => c.nowUnix * 1000,
    log: (event) => void events.push(event),
    ...options,
    policy,
  });
  return {
    gate,
    store,
    events,
    dir: temp.dir,
    cleanup: async () => {
      await store.close();
      temp.cleanup();
    },
  };
}

export const hookContext = (c: RecordedCase): { paymentPayload: unknown; requirements: unknown } => ({
  paymentPayload: c.paymentPayload,
  requirements: c.requirements,
});

export const storedIds = async (store: FileReceiptStore): Promise<string[]> =>
  (await store.list({ limit: 100 })).map((s) => s.receipt.id);

export type { Receipt };
