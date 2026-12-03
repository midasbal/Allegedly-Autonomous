import { describe, expect, it } from 'vitest';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  ADVERT_SCHEMA,
  advertAsExtension,
  buildAdvert,
  parseAdvert,
  preflight,
  type AccountabilityAdvert,
  type AdvertRail,
} from '../src/accountability.js';
import { buildMandate } from '../src/mandate.js';
import { DEFAULT_POLICY } from '../src/policy.js';
import { resolveV2 } from '../src/resolver-v2.js';
import { TESTNET_GENESIS_HASH, TESTNET_REGISTRY } from '../src/registry.js';
import {
  loadRecordedCaseNs,
  loadRecordedCasesNs,
  loadNamespaceCase,
  namespaceCaseNames,
  type RecordedCase,
} from './support/fixtures.js';
import { asciiHex, withMandate } from './support/mandate-reader.js';
import { RecordedChainReader } from './support/recorded-reader.js';
import type { Policy } from '../src/types.js';
import type { VerdictV2 } from '../src/types-v2.js';

// The registry reads are RECORDED from the live testnet (the recorded cases of the gate suites, which hold both the legacy and
// the CAIP-2 namespace). The owner mandate answers are constructed (support/mandate-reader.ts).
const GENESIS = TESTNET_GENESIS_HASH;
const advertFor = (
  policy: Parameters<typeof buildAdvert>[0]['policy'],
  network = 'eip155:84532',
): AccountabilityAdvert =>
  buildAdvert({ policy, paymentNetwork: network, genesisHash: GENESIS, registry: TESTNET_REGISTRY });

describe('the advertisement', () => {
  it('says what the gate will do: network, registries, accepted namespaces, mandate and module policy, and a reserved payee', () => {
    const advert = advertFor({ ...DEFAULT_POLICY, mandate: 'enforce', modules: 'refuse' });
    expect(advert).toEqual({
      specVersion: '1',
      concordium: {
        network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
        genesisHash: GENESIS,
        keyRegistry: { index: '12801', subindex: '0' },
        agentRegistry: { index: '12802', subindex: '0' },
      },
      acceptNamespaces: ['eip155:84532', 'eip155'],
      mandate: 'enforce',
      modules: 'refuse',
      payee: null,
    });
  });

  it('follows the policy: the library defaults, a narrowed namespace list, and the other settings', () => {
    expect(advertFor(DEFAULT_POLICY)).toMatchObject({ mandate: 'off', modules: 'refuse' });
    expect(advertFor({ ...DEFAULT_POLICY, acceptNamespaces: ['eip155:84532'] }).acceptNamespaces).toEqual([
      'eip155:84532',
    ]);
    expect(advertFor({ ...DEFAULT_POLICY, modules: 'record', mandate: 'require' })).toMatchObject({
      mandate: 'require',
      modules: 'record',
    });
    expect(advertFor(DEFAULT_POLICY, 'eip155:8453').acceptNamespaces).toEqual(['eip155:8453', 'eip155']);
  });

  it('carries nothing of the payment: no payee address, amount, scheme or payment network is in it', () => {
    // the data of the advertisement (its schema names the optional `assets` of a native rail, which is a field name, not data)
    const text = JSON.stringify(advertAsExtension(advertFor({ ...DEFAULT_POLICY, mandate: 'enforce' })).info);
    for (const word of ['payTo', 'amount', 'scheme', 'maxTimeoutSeconds', 'asset', '0x'])
      expect(text, word).not.toContain(word);
    // the payment network appears only as a namespace to read keys under, never as a field that names it
    expect(Object.keys(advertFor(DEFAULT_POLICY)).sort()).toEqual([
      'acceptNamespaces',
      'concordium',
      'mandate',
      'modules',
      'payee',
      'specVersion',
    ]);
  });

  describe('rails: the EVM rail and the native one are both listed', () => {
    const rails: AdvertRail[] = [
      { kind: 'evm-exact-eip3009', network: 'eip155:84532' },
      {
        kind: 'ccd-exact-sponsored-v1',
        network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
        assets: ['CCD', 'EUDemo'],
      },
    ];
    const withRails = (): AccountabilityAdvert =>
      buildAdvert({
        policy: DEFAULT_POLICY,
        paymentNetwork: 'eip155:84532',
        genesisHash: TESTNET_GENESIS_HASH,
        registry: TESTNET_REGISTRY,
        rails: rails.map((r) => ({ ...r, ...(r.assets ? { assets: [...r.assets] } : {}) })),
      });

    it('lists both rails, round trips through the parser and the schema, and names no payee or amount', () => {
      const advert = withRails();
      expect(advert.rails).toHaveLength(2);
      expect(parseAdvert(advertAsExtension(advert))).toEqual({ ok: true, advert });
      const text = JSON.stringify(advert);
      for (const word of ['payTo', 'amount', 'scheme', 'maxTimeoutSeconds', '0x'])
        expect(text, word).not.toContain(word);
    });

    it('an advert with no rails has no rails field, so it is what it was before the native rail', () => {
      expect('rails' in advertFor(DEFAULT_POLICY)).toBe(false);
    });

    it.each([
      ['a rail of an unknown kind', (a: any) => void (a.rails[0].kind = 'sepa')],
      ['a native rail with no assets', (a: any) => void delete a.rails[1].assets],
      ['an EVM rail with assets', (a: any) => void (a.rails[0].assets = ['USDC'])],
      ['a native rail on an eip155 network', (a: any) => void (a.rails[1].network = 'eip155:1')],
      ['an unknown field in a rail', (a: any) => void (a.rails[0].payTo = 'x')],
      ['a repeated network', (a: any) => void (a.rails[1].network = a.rails[0].network)],
      ['an empty list', (a: any) => void (a.rails = [])],
      ['an asset that is not an id', (a: any) => void (a.rails[1].assets = ['has space'])],
    ])('refuses %s', (_name, change) => {
      const advert = JSON.parse(JSON.stringify(withRails()));
      change(advert);
      expect(parseAdvert(advert).ok).toBe(false);
    });
  });

  it('is the x402 convention of an info and its schema, and round trips through the parser', () => {
    const advert = advertFor({ ...DEFAULT_POLICY, mandate: 'require' });
    const ext = advertAsExtension(advert);
    expect(ext.info).toEqual(advert);
    expect(ext.schema).toBe(ADVERT_SCHEMA);
    expect(parseAdvert(ext)).toEqual({ ok: true, advert });
    expect(parseAdvert(advert)).toEqual({ ok: true, advert });
    expect(parseAdvert(JSON.parse(JSON.stringify(ext)))).toEqual({ ok: true, advert });
    expect(ACCOUNTABILITY_EXTENSION_KEY).toBe('allegedly-autonomous');
  });
});

describe('reading an advertisement as untrusted input', () => {
  const good = advertFor({ ...DEFAULT_POLICY, mandate: 'enforce' });
  const mutate = (change: (a: Record<string, any>) => void): unknown => {
    const copy = structuredClone(good) as unknown as Record<string, any>;
    change(copy);
    return copy;
  };

  it.each([
    ['an unknown field', (a: Record<string, any>) => void (a['extra'] = 1)],
    ['a version it does not know', (a: Record<string, any>) => void (a['specVersion'] = '2')],
    ['no version', (a: Record<string, any>) => void delete a['specVersion']],
    [
      'a network that does not match its genesis',
      (a: Record<string, any>) => void (a['concordium'].network = 'ccd:00000000000000000000000000000000'),
    ],
    ['a genesis that is not a hash', (a: Record<string, any>) => void (a['concordium'].genesisHash = 'abc')],
    [
      'a registry that is not a contract address',
      (a: Record<string, any>) => void (a['concordium'].keyRegistry = { index: 'x', subindex: '0' }),
    ],
    [
      'a registry with a number instead of text',
      (a: Record<string, any>) => void (a['concordium'].agentRegistry = { index: 12802, subindex: 0 }),
    ],
    ['no namespaces', (a: Record<string, any>) => void (a['acceptNamespaces'] = [])],
    [
      'too many namespaces',
      (a: Record<string, any>) =>
        void (a['acceptNamespaces'] = Array.from({ length: 9 }, (_v, i) => `eip155:${i + 1}`)),
    ],
    [
      'a namespace that is not one',
      (a: Record<string, any>) => void (a['acceptNamespaces'] = ['eip155:084532']),
    ],
    ['a repeated namespace', (a: Record<string, any>) => void (a['acceptNamespaces'] = ['eip155', 'eip155'])],
    ['a mandate policy that is not one', (a: Record<string, any>) => void (a['mandate'] = 'always')],
    ['a module policy that is not one', (a: Record<string, any>) => void (a['modules'] = 'whatever')],
    [
      'a payee that is not null',
      (a: Record<string, any>) => void (a['payee'] = '0x1111111111111111111111111111111111111111'),
    ],
    ['no payee field', (a: Record<string, any>) => void delete a['payee']],
  ])('refuses %s, and never acts on a part of it', (_name, change) => {
    expect(parseAdvert(mutate(change)).ok).toBe(false);
  });

  it.each([undefined, null, 5, 'text', [], [1], true])('refuses %j', (value) => {
    expect(parseAdvert(value).ok).toBe(false);
  });

  it('never throws, on any value', () => {
    for (const value of [
      { info: null },
      { info: [] },
      { info: { concordium: 5 } },
      Object.create(null),
      { __proto__: { specVersion: '1' } },
      { info: { specVersion: '1', concordium: { keyRegistry: null } } },
    ])
      expect(() => parseAdvert(value)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------------------------------

const payment = (c: RecordedCase) => ({
  network: c.requirements.network,
  asset: c.requirements.asset,
  payTo: c.requirements.payTo,
  value: c.requirements.amount,
});
/** What the gate's resolution says for a recorded payment, and the key it recovered. */
async function gateVerdict(
  c: RecordedCase,
  policy: Policy,
  reader = new RecordedChainReader(c.calls),
): Promise<{ verdict: VerdictV2; publicKey: string | null; chained: boolean }> {
  const { verdict, body } = await resolveV2({
    paymentPayload: c.paymentPayload,
    requirements: c.requirements,
    policy,
    reader,
    nowUnix: c.nowUnix,
  });
  return {
    verdict,
    publicKey: body.payer?.kind === 'evm-key' ? body.payer.publicKey : null,
    chained: body.chain !== null,
  };
}

describe('the preflight against recorded states', () => {
  const accountable = loadRecordedCaseNs('accountable');
  const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';

  it('lets an accountable key through, and records the block it read at', async () => {
    const { publicKey } = await gateVerdict(accountable, accountable.policy);
    const result = await preflight({
      reader: new RecordedChainReader(accountable.calls),
      advert: advertFor(accountable.policy),
      publicKey: publicKey!,
      payment: payment(accountable),
    });
    expect(result).toMatchObject({
      ran: true,
      verdict: { decision: 'accept', reason: 'accountable' },
      selected: { namespace: expect.any(String), keyOwner: OWNER },
    });
    expect((result as { block: { hash: string } }).block.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a key whose binding was revoked, with the reason the gate gives', async () => {
    const revoked = loadRecordedCaseNs('key-revoked');
    const { publicKey } = await gateVerdict(revoked, revoked.policy);
    const result = await preflight({
      reader: new RecordedChainReader(revoked.calls),
      advert: advertFor(revoked.policy),
      publicKey: publicKey!,
      payment: payment(revoked),
    });
    expect(result).toMatchObject({ ran: true, verdict: { decision: 'refuse', reason: 'key_revoked' } });
  });

  it('does not judge an advertisement for another Concordium network, or for other registries than the ones it trusts', async () => {
    const { publicKey } = await gateVerdict(accountable, accountable.policy);
    const reader = new RecordedChainReader(accountable.calls);
    const advert = advertFor(accountable.policy);
    const otherNetwork = {
      ...advert,
      concordium: { ...advert.concordium, genesisHash: 'f'.repeat(64), network: `ccd:${'f'.repeat(32)}` },
    };
    expect(
      await preflight({ reader, advert: otherNetwork, publicKey: publicKey!, payment: payment(accountable) }),
    ).toMatchObject({ ran: false });
    const otherRegistry = {
      ...advert,
      concordium: { ...advert.concordium, agentRegistry: { index: '99999', subindex: '0' } },
    };
    expect(
      await preflight({
        reader,
        advert: otherRegistry,
        publicKey: publicKey!,
        payment: payment(accountable),
      }),
    ).toMatchObject({ ran: false, why: expect.stringContaining('other registries') });
  });

  it('refuses module_untrusted when the seller refuses untrusted modules, and lets the key through when the seller only records them', async () => {
    const { publicKey } = await gateVerdict(accountable, accountable.policy);
    const reader = new RecordedChainReader(accountable.calls);
    const none = { keyRegistry: [], agentRegistry: [] };
    const refuse = await preflight({
      reader,
      advert: advertFor({ ...accountable.policy, modules: 'refuse' }),
      publicKey: publicKey!,
      payment: payment(accountable),
      trustedModules: none,
    });
    expect(refuse).toMatchObject({ ran: true, verdict: { decision: 'refuse', reason: 'module_untrusted' } });
    const record = await preflight({
      reader,
      advert: advertFor({ ...accountable.policy, modules: 'record' }),
      publicKey: publicKey!,
      payment: payment(accountable),
      trustedModules: none,
    });
    expect(record).toMatchObject({ ran: true, verdict: { decision: 'accept' } });
  });

  describe('the owner mandate, for the agent itself', () => {
    const slot = (c: RecordedCase) =>
      Math.floor(
        Date.parse(
          (c.calls.find((x) => x.method === 'finalizedBlock')!.result as { slotTime: string }).slotTime,
        ) / 1000,
      );
    const mandate = (over: Partial<Parameters<typeof buildMandate>[0]> = {}) =>
      asciiHex(
        buildMandate({
          owner: OWNER,
          net: 'eip155:84532',
          asset: accountable.requirements.asset,
          max: 20000,
          payees: [accountable.requirements.payTo],
          exp: slot(accountable) + 3600,
          ...over,
        }),
      );
    const run = async (
      valueHex: string | null,
      policy: 'off' | 'enforce' | 'require',
      pay = payment(accountable),
    ) => {
      const { publicKey } = await gateVerdict(accountable, accountable.policy);
      return preflight({
        reader: withMandate(new RecordedChainReader(accountable.calls), valueHex),
        advert: advertFor({ ...accountable.policy, mandate: policy }),
        publicKey: publicKey!,
        payment: pay,
      });
    };

    it('reads no mandate when the seller does not check one', async () => {
      expect(await run(mandate({ max: 1 }), 'off')).toMatchObject({
        ran: true,
        verdict: { decision: 'accept' },
        mandate: null,
      });
    });

    it('refuses a payment that would break the owner own mandate, naming the field, before anything is signed', async () => {
      expect(await run(mandate({ max: 5000 }), 'enforce')).toMatchObject({
        verdict: { decision: 'refuse', reason: 'mandate_violation', detail: { field: 'max' } },
      });
      expect(
        await run(mandate({ payees: ['0x2222222222222222222222222222222222222222'] }), 'enforce'),
      ).toMatchObject({ verdict: { detail: { field: 'payee' } } });
      expect(await run(mandate({ exp: slot(accountable) }), 'enforce')).toMatchObject({
        verdict: { detail: { field: 'expired' } },
      });
      expect(await run(asciiHex('junk'), 'enforce')).toMatchObject({
        verdict: { detail: { field: 'malformed' } },
      });
    });

    it('lets a payment inside the mandate through, and a mandate that names another owner is stale and does not bind', async () => {
      expect(await run(mandate(), 'enforce')).toMatchObject({
        verdict: { decision: 'accept' },
        mandate: { status: 'valid' },
      });
      expect(
        await run(
          mandate({ owner: '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann', max: 1 }),
          'enforce',
        ),
      ).toMatchObject({ verdict: { decision: 'accept' }, mandate: { status: 'stale' } });
    });

    it('under "require", an agent with no mandate would be refused, and says so', async () => {
      expect(await run(null, 'require')).toMatchObject({
        verdict: { decision: 'refuse', reason: 'mandate_required' },
      });
      expect(await run(null, 'enforce')).toMatchObject({
        verdict: { decision: 'accept' },
        mandate: { status: 'absent' },
      });
    });
  });

  it('throws when a read fails, so the caller decides: it never turns a failed read into a verdict', async () => {
    const { publicKey } = await gateVerdict(accountable, accountable.policy);
    await expect(
      preflight({
        reader: new RecordedChainReader([]),
        advert: advertFor(accountable.policy),
        publicKey: publicKey!,
        payment: payment(accountable),
      }),
    ).rejects.toBeDefined();
  });
});

describe('the preflight reaches the reason that was recorded for each real state', () => {
  // expectReason is what the live testnet state was recorded to be (see scripts/record-fixtures.ts), not what any code computes
  const decidedByChain = [
    'accountable',
    'key_not_bound',
    'key_revoked',
    'key_bound_no_active_agent',
    'owner_mismatch',
  ];
  const cases = loadRecordedCasesNs().filter((c) => decidedByChain.includes(c.expectReason));

  it('there are recorded states for every one of those reasons', () => {
    expect(new Set(cases.map((c) => c.expectReason))).toEqual(new Set(decidedByChain));
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const reader = new RecordedChainReader(c.calls);
    const { publicKey } = await gateVerdict(c, c.policy, reader);
    const result = await preflight({
      reader,
      advert: advertFor(c.policy),
      publicKey: publicKey!,
      payment: payment(c),
    });
    expect(result.ran).toBe(true);
    if (result.ran) expect(result.verdict.reason).toBe(c.expectReason);
  });
});

describe('the preflight and the gate agree, over every recorded state', () => {
  const recorded = loadRecordedCasesNs().map((c) => [`gate case ${c.name}`, c] as const);
  const namespaced = namespaceCaseNames().map((n) => {
    const c = loadNamespaceCase(n);
    return [`namespace case ${n}`, { ...c, policy: c.policy } as unknown as RecordedCase] as const;
  });

  it.each([...recorded, ...namespaced])(
    '%s: the verdict is the gate verdict, whenever the chain decides it',
    async (_name, c) => {
      const reader = new RecordedChainReader(c.calls);
      const gate = await gateVerdict(c, c.policy, reader);
      // a refusal about the payment itself (a bad signature, expired authorization) happens before any chain read: not in scope
      if (!gate.chained || gate.publicKey === null) return;
      const result = await preflight({
        reader,
        advert: advertFor(c.policy),
        publicKey: gate.publicKey,
        payment: payment(c),
      });
      expect(result.ran).toBe(true);
      if (result.ran) {
        // pin_mismatch needs the seller's pin book, which the agent cannot see: the preflight stops at what the chain says
        if (gate.verdict.decision === 'refuse' && gate.verdict.reason === 'pin_mismatch') return;
        expect(result.verdict).toEqual(gate.verdict);
      }
    },
  );
});
