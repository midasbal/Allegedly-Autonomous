import { describe, expect, it } from 'vitest';
import type { ChainReader } from '../src/chain/reader.js';
import {
  MAINNET_GENESIS_HASH,
  NETWORK_CONFIGS,
  isTrustedModule,
  networkByGenesis,
  parseTrustedModules,
  type TrustedModules,
} from '../src/networks.js';
import { parsePolicy, parsePolicyV2 } from '../src/policy.js';
import { finalizeReceiptV2 } from '../src/receipt.js';
import { validateReceiptV2 } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import { resolveV2 } from '../src/resolver-v2.js';
import type { ReceiptV2 } from '../src/types-v2.js';
import { loadNamespaceCase } from './support/fixtures.js';
import { RecordedChainReader } from './support/recorded-reader.js';
import { schemaErrorsV2 } from './support/schema.js';

// RECORDED from the live Concordium testnet (the demo payer key after migration step 3): accountable under eip155:84532.
const c = loadNamespaceCase('payer-migrated-now');
const KEY_MODULE = NETWORK_CONFIGS.testnet.trustedModules.keyRegistry[0]!.moduleRef;
const AGENT_MODULE = NETWORK_CONFIGS.testnet.trustedModules.agentRegistry[0]!.moduleRef;
const note = 'a test set';

/** Counts the calls that read registry state, to show that nothing was read from an untrusted registry. */
function counting(inner: ChainReader): { reader: ChainReader; calls: Record<string, number> } {
  const calls: Record<string, number> = {};
  const wrap =
    <A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      calls[name] = (calls[name] ?? 0) + 1;
      return fn(...args);
    };
  return {
    calls,
    reader: {
      genesisHash: wrap('genesisHash', () => inner.genesisHash()),
      finalizedBlock: wrap('finalizedBlock', () => inner.finalizedBlock()),
      blockInfo: wrap('blockInfo', (h: string) => inner.blockInfo(h)),
      moduleRefAt: wrap('moduleRefAt', (...a: Parameters<ChainReader['moduleRefAt']>) =>
        inner.moduleRefAt(...a),
      ),
      encodeParameter: wrap('encodeParameter', (...a: Parameters<ChainReader['encodeParameter']>) =>
        inner.encodeParameter(...a),
      ),
      invoke: wrap('invoke', (...a: Parameters<ChainReader['invoke']>) => inner.invoke(...a)),
      decodeReturn: wrap('decodeReturn', (...a: Parameters<ChainReader['decodeReturn']>) =>
        inner.decodeReturn(...a),
      ),
    },
  };
}

const resolveWith = (options: {
  trustedModules?: TrustedModules;
  modules?: 'refuse' | 'record';
  reader?: ChainReader;
}) =>
  resolveV2({
    paymentPayload: c.paymentPayload,
    requirements: c.requirements,
    policy: { ...c.policy, ...(options.modules ? { modules: options.modules } : {}) },
    reader: options.reader ?? new RecordedChainReader(c.calls),
    nowUnix: c.nowUnix,
    ...(options.trustedModules ? { trustedModules: options.trustedModules } : {}),
  });
const without = (which: 'keyRegistry' | 'agentRegistry' | 'both'): TrustedModules => ({
  keyRegistry: which === 'agentRegistry' ? [{ moduleRef: KEY_MODULE, note }] : [],
  agentRegistry: which === 'keyRegistry' ? [{ moduleRef: AGENT_MODULE, note }] : [],
});
const seal = (body: Awaited<ReturnType<typeof resolveWith>>['body']): Promise<ReceiptV2> =>
  finalizeReceiptV2(body, {});
const failed = (report: { checks: { name: string; result: string }[] }): string[] =>
  report.checks.filter((x) => x.result === 'fail').map((x) => x.name);
const check = (report: { checks: { name: string; result: string; detail: string }[] }, name: string) =>
  report.checks.find((x) => x.name === name);

describe('the trusted module set', () => {
  it('holds full 64 hex references for testnet and mainnet, each with a note on where it came from', () => {
    for (const network of Object.values(NETWORK_CONFIGS)) {
      for (const role of ['keyRegistry', 'agentRegistry'] as const) {
        expect(network.trustedModules[role].length).toBeGreaterThan(0);
        for (const m of network.trustedModules[role]) {
          expect(m.moduleRef).toMatch(/^[0-9a-f]{64}$/);
          expect(m.note.length).toBeGreaterThan(20);
        }
      }
    }
    expect(NETWORK_CONFIGS.testnet.registry.keyRegistry.index).toBe('12801');
    expect(NETWORK_CONFIGS.testnet.registry.agentRegistry.index).toBe('12802');
    expect(NETWORK_CONFIGS.mainnet.registry.keyRegistry.index).toBe('10081');
    expect(NETWORK_CONFIGS.mainnet.registry.agentRegistry.index).toBe('10082');
  });

  it('is found by genesis hash, and an unknown chain has none', () => {
    expect(networkByGenesis(NETWORK_CONFIGS.testnet.genesisHash)?.name).toBe('testnet');
    expect(networkByGenesis(MAINNET_GENESIS_HASH)?.name).toBe('mainnet');
    expect(networkByGenesis('00'.repeat(32))).toBeUndefined();
  });

  it('isTrustedModule is exact, per registry', () => {
    const t = NETWORK_CONFIGS.testnet.trustedModules;
    expect(isTrustedModule(t, 'keyRegistry', KEY_MODULE)).toBe(true);
    expect(isTrustedModule(t, 'agentRegistry', KEY_MODULE)).toBe(false);
    expect(isTrustedModule(t, 'keyRegistry', KEY_MODULE.slice(0, 63))).toBe(false);
  });

  it('parseTrustedModules accepts a well-formed set, including an empty list, and refuses anything else', () => {
    expect(
      parseTrustedModules({ keyRegistry: [{ moduleRef: KEY_MODULE, note }], agentRegistry: [] })
        .agentRegistry,
    ).toEqual([]);
    for (const bad of [
      null,
      [],
      {},
      { keyRegistry: [], agentRegistry: [], extra: 1 },
      { keyRegistry: [{ moduleRef: KEY_MODULE.slice(1), note }], agentRegistry: [] },
      { keyRegistry: [{ moduleRef: KEY_MODULE.toUpperCase(), note }], agentRegistry: [] },
      { keyRegistry: [{ moduleRef: KEY_MODULE }], agentRegistry: [] },
      { keyRegistry: [{ moduleRef: KEY_MODULE, note: '' }], agentRegistry: [] },
      { keyRegistry: [{ moduleRef: KEY_MODULE, note, extra: 1 }], agentRegistry: [] },
      { keyRegistry: 'x', agentRegistry: [] },
    ])
      expect(() => parseTrustedModules(bad)).toThrow();
  });
});

describe('policy.modules', () => {
  it('is "refuse" or "record" in a v2 policy, written out in every v2 receipt, and refused in a v1 policy', () => {
    expect(parsePolicyV2({ ...c.policy, modules: 'record' }).modules).toBe('record');
    expect(() => parsePolicyV2({ ...c.policy, modules: 'ignore' })).toThrow('"refuse" or "record"');
    expect(() => parsePolicy({ ...c.policy, modules: 'refuse' })).toThrow('unknown property');
  });
});

describe('the gate side: resolution with the trusted set', () => {
  it('accepts when both registries run a trusted module, and records the effective module policy', async () => {
    const { verdict, body } = await resolveWith({});
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.policy.modules).toBe('refuse');
    expect(body.chain?.untrustedModules).toBeUndefined();
    expect(validateReceiptV2(await seal(body))).toEqual([]);
  });

  it.each([
    ['the agent registry', 'agentRegistry', AGENT_MODULE],
    ['the key registry', 'keyRegistry', KEY_MODULE],
  ] as const)(
    'refuses module_untrusted when %s runs a module outside the set, naming it',
    async (_n, bad, ref) => {
      const { verdict, body } = await resolveWith({ trustedModules: without(bad) });
      expect(verdict).toEqual({
        decision: 'refuse',
        reason: 'module_untrusted',
        detail: { registry: bad, moduleRef: ref },
      });
      expect(body.decoded).toBeNull();
      expect(body.binding.matched).toBeNull();
      expect(body.reads).toEqual([]);
      expect(body.chain?.block.hash).toBe(c.block?.hash);
      const receipt = await seal(body);
      expect(validateReceiptV2(receipt)).toEqual([]);
      expect(schemaErrorsV2(receipt)).toEqual([]);
    },
  );

  it('names the key registry first when both are untrusted', async () => {
    const { verdict } = await resolveWith({ trustedModules: without('both') });
    expect(verdict).toMatchObject({
      reason: 'module_untrusted',
      detail: { registry: 'keyRegistry', moduleRef: KEY_MODULE },
    });
  });

  it('reads nothing from a registry whose module is not trusted: no parameter is encoded and no contract is invoked', async () => {
    const { reader, calls } = counting(new RecordedChainReader(c.calls));
    await resolveWith({ trustedModules: without('both'), reader });
    expect(calls['invoke']).toBeUndefined();
    expect(calls['encodeParameter']).toBeUndefined();
    expect(calls['decodeReturn']).toBeUndefined();
    // the two module lookups are the only registry calls, and the accepted path reuses them instead of repeating them
    expect(calls['moduleRefAt']).toBe(2);
    const accepted = counting(new RecordedChainReader(c.calls));
    await resolveWith({ reader: accepted.reader });
    expect(accepted.calls['moduleRefAt']).toBe(2);
  });

  it('with "record" it accepts, and flags the untrusted module in the receipt', async () => {
    const { verdict, body } = await resolveWith({
      trustedModules: without('agentRegistry'),
      modules: 'record',
    });
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.policy.modules).toBe('record');
    expect(body.chain?.untrustedModules).toEqual([{ registry: 'agentRegistry', moduleRef: AGENT_MODULE }]);
    expect(body.reads.length).toBe(4);
    const receipt = await seal(body);
    expect(validateReceiptV2(receipt)).toEqual([]);
    expect(schemaErrorsV2(receipt)).toEqual([]);
  });

  it('a chain with no configured trusted set trusts nothing, so it fails closed', async () => {
    const recorded = new RecordedChainReader(c.calls);
    const odd: ChainReader = {
      genesisHash: async () => '11'.repeat(32),
      finalizedBlock: () => recorded.finalizedBlock(),
      blockInfo: (h) => recorded.blockInfo(h),
      moduleRefAt: (a, b) => recorded.moduleRefAt(a, b),
      encodeParameter: (a) => recorded.encodeParameter(a),
      invoke: (a) => recorded.invoke(a),
      decodeReturn: (a) => recorded.decodeReturn(a),
    };
    const { verdict } = await resolveWith({ reader: odd });
    expect(verdict).toMatchObject({ reason: 'module_untrusted', detail: { registry: 'keyRegistry' } });
    expect((await resolveWith({ reader: odd, modules: 'record' })).verdict.decision).toBe('accept');
  });
});

describe('replay and the replayer trusted set', () => {
  const offline = { reader: new RecordedChainReader(c.calls), recorderAccountability: false };

  it('an accepted receipt on trusted modules passes modules.trusted', async () => {
    const report = await replay(await seal((await resolveWith({})).body), offline);
    expect(failed(report)).toEqual([]);
    expect(check(report, 'modules.trusted')?.result).toBe('pass');
  });

  it('a module outside the replayer set is a warning, not a failure, and the reads still pass byte for byte', async () => {
    const receipt = await seal((await resolveWith({})).body);
    const report = await replay(receipt, { ...offline, trustedModules: without('agentRegistry') });
    expect(report.ok).toBe(true);
    expect(failed(report)).toEqual([]);
    const modules = check(report, 'modules.trusted');
    expect(modules?.result).toBe('warn');
    expect(modules?.detail).toContain(`agentRegistry ${AGENT_MODULE}`);
    expect(modules?.detail).toContain('still checked byte for byte');
    expect(check(report, 'read.agentByExternalReference[eip155:84532].return')?.result).toBe('pass');
  });

  it('a record-mode receipt replays ok too, with the same warning when this verifier does not trust the module', async () => {
    const receipt = await seal(
      (await resolveWith({ trustedModules: without('keyRegistry'), modules: 'record' })).body,
    );
    const trustedHere = await replay(receipt, offline);
    expect(check(trustedHere, 'modules.trusted')?.result).toBe('pass');
    const strict = await replay(receipt, { ...offline, trustedModules: without('both') });
    expect(strict.ok).toBe(true);
    expect(check(strict, 'modules.trusted')?.detail).toContain('keyRegistry');
  });

  it('a module_untrusted refusal is confirmed against the node, and what the verifier thinks of the module is reported', async () => {
    const receipt = await seal((await resolveWith({ trustedModules: without('keyRegistry') })).body);
    const report = await replay(receipt, offline);
    expect(failed(report)).toEqual([]);
    expect(check(report, 'module.ref')?.result).toBe('pass');
    expect(check(report, 'reads.coverage')?.result).toBe('skip');
    expect(check(report, 'verdict.reevaluated')?.result).toBe('skip');
    expect(check(report, 'modules.trusted')?.result).toBe('pass');
    const agrees = await replay(receipt, { ...offline, trustedModules: without('keyRegistry') });
    expect(check(agrees, 'modules.trusted')?.result).toBe('warn');
    expect(agrees.ok).toBe(true);
  });

  it('a refusal that names another module than the registry ran fails module.ref', async () => {
    const { body } = await resolveWith({ trustedModules: without('keyRegistry') });
    const forged = structuredClone(body);
    if (forged.verdict.reason === 'module_untrusted') forged.verdict.detail.moduleRef = 'ab'.repeat(32);
    const report = await replay(await seal(forged), offline);
    expect(failed(report)).toContain('module.ref');
    expect(report.ok).toBe(false);
  });
});

describe('the validator and the schema on module_untrusted', () => {
  it('both reject a detail that is missing, malformed or about a registry that does not exist', async () => {
    const { body } = await resolveWith({ trustedModules: without('keyRegistry') });
    const mutate = (change: (b: Record<string, any>) => void): ReceiptV2 => {
      const copy = structuredClone(body) as unknown as Record<string, any>;
      change(copy);
      return { v: '2', id: 'a'.repeat(64), body: copy } as unknown as ReceiptV2;
    };
    for (const change of [
      (b: Record<string, any>) => void delete b['verdict'].detail,
      (b: Record<string, any>) => void (b['verdict'].detail = 'agentRegistry'),
      (b: Record<string, any>) => void (b['verdict'].detail.registry = 'registry'),
      (b: Record<string, any>) => void (b['verdict'].detail.moduleRef = 'abc'),
      (b: Record<string, any>) => void (b['verdict'].detail.extra = 1),
      (b: Record<string, any>) => void (b['policy'].modules = 'ignore'),
      (b: Record<string, any>) => void (b['chain'].untrustedModules = []),
      (b: Record<string, any>) =>
        void (b['chain'].untrustedModules = [{ registry: 'x', moduleRef: 'ab'.repeat(32) }]),
    ]) {
      const receipt = mutate(change);
      expect(validateReceiptV2(receipt).length).toBeGreaterThan(0);
      expect(schemaErrorsV2(receipt).length).toBeGreaterThan(0);
    }
  });
});
