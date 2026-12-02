import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_POLICY,
  FailoverChainReader,
  NETWORK_CONFIGS,
  type ChainReader,
  type Policy,
  type ReceiptV2,
  type TrustedModules,
} from '@allegedly-autonomous/core';
import { loadNamespaceCase, type RecordedCase } from '../../core/test/support/fixtures.js';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';
import { schemaErrors } from '../../core/test/support/schema.js';
import { AccountabilityGate, FileReceiptStore } from '../src/index.js';
import { CountingReader, harness, hookContext, recorder, tempDir, type Harness } from './support.js';

// RECORDED from the live Concordium testnet: the demo payer key, accountable under eip155:84532 after the migration.
const ns = loadNamespaceCase('payer-migrated-now');
const c = ns as unknown as RecordedCase;
const policy: Policy = { ...DEFAULT_POLICY, acceptNamespaces: ['eip155:84532', 'eip155'] };
const trusted = NETWORK_CONFIGS.testnet.trustedModules;
const withoutAgentModule: TrustedModules = { keyRegistry: trusted.keyRegistry, agentRegistry: [] };

const open: Harness[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.cleanup();
});
const make = async (options: Parameters<typeof harness>[1]): Promise<Harness> => {
  const h = await harness(c, { policy, ...options });
  open.push(h);
  return h;
};
const lastReceipt = async (h: Harness): Promise<ReceiptV2> =>
  (await h.store.list({ limit: 1 }))[0]!.receipt as ReceiptV2;

describe('module pinning in the gate', () => {
  it('accepts with the built-in trusted set', async () => {
    const h = await make({});
    expect(await h.gate.beforeVerify(hookContext(c))).toBeUndefined();
    expect((await lastReceipt(h)).body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
  });

  it('refuses module_untrusted before any registry read, and keeps a receipt that names the registry and the module', async () => {
    const reader = new CountingReader(new RecordedChainReader(c.calls));
    const h = await make({ reader, trustedModules: withoutAgentModule });
    const result = await h.gate.beforeVerify(hookContext(c));
    // the answer to the payer does not say which registry or module
    expect(result).toMatchObject({ abort: true, reason: 'aa_not_accountable:module_untrusted' });
    expect(JSON.stringify(result)).not.toContain(trusted.agentRegistry[0]!.moduleRef);
    const receipt = await lastReceipt(h);
    expect(receipt.body.verdict).toEqual({
      decision: 'refuse',
      reason: 'module_untrusted',
      detail: { registry: 'agentRegistry', moduleRef: trusted.agentRegistry[0]!.moduleRef },
    });
    expect(receipt.body.reads).toEqual([]);
    expect(schemaErrors(receipt)).toEqual([]);
    expect(receipt.recorderSignature).toBeDefined();
    expect(h.events.find((e) => e.event === 'verify')).toMatchObject({
      decision: 'refuse',
      reason: 'module_untrusted',
    });
  });

  it('with policy.modules "record" it accepts and flags the module in the receipt', async () => {
    const h = await make({ trustedModules: withoutAgentModule, policy: { ...policy, modules: 'record' } });
    expect(await h.gate.beforeVerify(hookContext(c))).toBeUndefined();
    const receipt = await lastReceipt(h);
    expect(receipt.body.verdict.decision).toBe('accept');
    expect(receipt.body.policy.modules).toBe('record');
    expect(receipt.body.chain?.untrustedModules).toEqual([
      { registry: 'agentRegistry', moduleRef: trusted.agentRegistry[0]!.moduleRef },
    ]);
    expect(schemaErrors(receipt)).toEqual([]);
  });

  it('refuses at construction a policy whose module setting is neither refuse nor record', async () => {
    const temp = tempDir();
    const store = await FileReceiptStore.open({ dir: temp.dir });
    try {
      expect(
        () =>
          new AccountabilityGate({
            reader: new RecordedChainReader(c.calls),
            recorder,
            store,
            policy: { ...policy, modules: 'ignore' as never },
          }),
      ).toThrow('policy.modules');
    } finally {
      await store.close();
      temp.cleanup();
    }
  });
});

describe('a failed cross-check in the gate', () => {
  it('refuses without naming the nodes to the payer, and the receipt names both', async () => {
    const recorded = (): ChainReader => new RecordedChainReader(c.calls);
    const disagreeing: ChainReader = {
      ...recorded(),
      blockInfo: async (hash) => ({ ...(await recorded().blockInfo(hash)), hash: 'cc'.repeat(32) }),
    } as ChainReader;
    const reader = new FailoverChainReader({
      expectedGenesis: NETWORK_CONFIGS.testnet.genesisHash,
      endpoints: [
        { host: 'a.test', port: 20000, transport: 'tls' },
        { host: 'b.test', port: 20000, transport: 'tls' },
      ],
      crossCheck: true,
      makeReader: (config) => (config.host === 'a.test' ? recorded() : disagreeing),
    });
    const h = await make({ reader });
    const result = await h.gate.beforeVerify(hookContext(c));
    expect(result).toMatchObject({ abort: true, reason: 'aa_not_accountable:chain_read_failed:crosscheck' });
    expect(JSON.stringify(result)).not.toContain('a.test');
    const receipt = await lastReceipt(h);
    expect(receipt.body.verdict).toMatchObject({
      reason: 'chain_read_failed',
      detail: { kind: 'crosscheck_disagreement', endpoints: ['a.test:20000', 'b.test:20000'] },
    });
    expect(schemaErrors(receipt)).toEqual([]);
  });
});
