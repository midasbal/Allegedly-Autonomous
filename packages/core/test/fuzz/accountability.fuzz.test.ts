import fc from 'fast-check';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { buildAdvert, parseAdvert, preflight } from '../../src/accountability.js';
import { buildMandate } from '../../src/mandate.js';
import { DEFAULT_POLICY } from '../../src/policy.js';
import { TESTNET_GENESIS_HASH, TESTNET_REGISTRY } from '../../src/registry.js';
import { resolveV2 } from '../../src/resolver-v2.js';
import { loadRecordedCaseNs } from '../support/fixtures.js';
import { announce, fuzz } from '../support/fuzz.js';
import { compressedOf, signPaymentFor, swapKey } from '../support/keyswap.js';
import { asciiHex, withMandate } from '../support/mandate-reader.js';
import { address } from '../support/mandate-generators.js';
import { RecordedChainReader } from '../support/recorded-reader.js';

announce('accountability.fuzz');

// The registry reads are RECORDED (the demo agent's key, owner and agent at a real block). A fresh signing key is swapped into
// those recorded bytes, so every random payment below can be properly signed and run through the real resolver, which is the
// gate's decision. The owner mandate answers are constructed over the recorded reads (support/mandate-reader.ts).
const c = loadRecordedCaseNs('accountable');
const ORIGINAL = '027982a89ff691861f96953c250fb81720b31c4ffca6bd6f4bab872e2c1169e7c2';
const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const OTHER = '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann';
const SELLER = c.requirements.payTo;
const STRANGER = '0x2222222222222222222222222222222222222222';
const USDC = c.requirements.asset;
const key = privateKeyToAccount(generatePrivateKey());
const calls = swapKey(c.calls, ORIGINAL, compressedOf(key));
const slot = Math.floor(
  Date.parse((c.calls.find((x) => x.method === 'finalizedBlock')!.result as { slotTime: string }).slotTime) /
    1000,
);
const policyBase = { ...DEFAULT_POLICY, acceptNamespaces: c.policy.acceptNamespaces };

const mandateValue = fc.oneof(
  { weight: 1, arbitrary: fc.constant(null) },
  { weight: 1, arbitrary: fc.constant('') },
  { weight: 1, arbitrary: fc.constantFrom(asciiHex('junk'), asciiHex('v=1;oops'), 'ff00') },
  {
    weight: 6,
    arbitrary: fc
      .record({
        owner: fc.constantFrom(OWNER, OWNER, OWNER, OTHER),
        max: fc.option(fc.integer({ min: 0, max: 40_000 }), { nil: undefined }),
        asset: fc.option(fc.oneof(fc.constant(USDC), address), { nil: undefined }),
        payees: fc.option(fc.constantFrom([SELLER], [STRANGER], [SELLER, STRANGER]), { nil: undefined }),
        exp: fc.constantFrom(slot + 3600, slot + 1, slot, slot - 1),
      })
      .filter((m) => m.max !== undefined || m.asset !== undefined || m.payees !== undefined)
      .map((m) =>
        asciiHex(
          buildMandate({
            owner: m.owner,
            net: 'eip155:84532',
            exp: m.exp,
            ...(m.max !== undefined ? { max: m.max } : {}),
            ...(m.asset !== undefined ? { asset: m.asset } : {}),
            ...(m.payees !== undefined ? { payees: [...m.payees] } : {}),
          }),
        ),
      ),
  },
);

describe('the agent preflight and the seller gate, over random mandates and payments', () => {
  it('give the same verdict on the same chain state, for every mandate policy', async () => {
    await fc.assert(
      fc.asyncProperty(
        mandateValue,
        fc.constantFrom<'off' | 'enforce' | 'require'>('off', 'enforce', 'require'),
        fc.integer({ min: 1, max: 40_000 }),
        fc.constantFrom(SELLER, STRANGER),
        fc.integer({ min: 1, max: 255 }),
        async (valueHex, mandate, amount, payTo, nonce) => {
          const requirements = { ...c.requirements, amount: String(amount), payTo };
          const reader = withMandate(new RecordedChainReader(calls), valueHex);
          const policy = { ...policyBase, mandate };
          // the seller's gate: the real resolver, over a payment this key signed for these requirements
          const paymentPayload = await signPaymentFor(key, requirements, c.nowUnix, nonce);
          const gate = await resolveV2({ paymentPayload, requirements, policy, reader, nowUnix: c.nowUnix });
          // the agent, before it signs: the same chain, the seller's advertised policy, the payment it is about to make
          const advert = buildAdvert({
            policy,
            paymentNetwork: requirements.network,
            genesisHash: TESTNET_GENESIS_HASH,
            registry: TESTNET_REGISTRY,
          });
          const agent = await preflight({
            reader,
            advert,
            publicKey: compressedOf(key),
            payment: {
              network: requirements.network,
              asset: requirements.asset,
              payTo: requirements.payTo,
              value: requirements.amount,
            },
          });
          expect(agent.ran).toBe(true);
          if (agent.ran) expect(agent.verdict).toEqual(gate.verdict);
          // a verdict that refuses names its reason, and an accept comes with the agent it selected
          if (agent.ran && agent.verdict.decision === 'accept') expect(agent.selected?.keyOwner).toBe(OWNER);
        },
      ),
      fuzz(150),
    );
  });

  it('a preflight refusal is never an accept at the gate: if the agent would not sign, the gate would not take it', async () => {
    await fc.assert(
      fc.asyncProperty(
        mandateValue,
        fc.integer({ min: 1, max: 40_000 }),
        fc.constantFrom(SELLER, STRANGER),
        async (valueHex, amount, payTo) => {
          const requirements = { ...c.requirements, amount: String(amount), payTo };
          const reader = withMandate(new RecordedChainReader(calls), valueHex);
          const policy = { ...policyBase, mandate: 'enforce' as const };
          const advert = buildAdvert({
            policy,
            paymentNetwork: requirements.network,
            genesisHash: TESTNET_GENESIS_HASH,
            registry: TESTNET_REGISTRY,
          });
          const agent = await preflight({
            reader,
            advert,
            publicKey: compressedOf(key),
            payment: {
              network: requirements.network,
              asset: requirements.asset,
              payTo,
              value: requirements.amount,
            },
          });
          if (!agent.ran || agent.verdict.decision !== 'refuse') return;
          const gate = await resolveV2({
            paymentPayload: await signPaymentFor(key, requirements, c.nowUnix, 7),
            requirements,
            policy,
            reader,
            nowUnix: c.nowUnix,
          });
          expect(gate.verdict.decision).toBe('refuse');
        },
      ),
      fuzz(100),
    );
  });
});

describe('advertisements, over random values', () => {
  it('parseAdvert never throws and never accepts a value that is not exactly an advertisement', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const parsed = parseAdvert(value);
        if (parsed.ok) {
          expect(parsed.advert.specVersion).toBe('1');
          expect(parsed.advert.payee).toBeNull();
          expect(parsed.advert.acceptNamespaces.length).toBeGreaterThanOrEqual(1);
        }
      }),
      fuzz(1500),
    );
  });

  it('one changed field of a good advertisement is refused or changes what is read, never ignored', () => {
    const good = buildAdvert({
      policy: { ...policyBase, mandate: 'enforce' },
      paymentNetwork: 'eip155:84532',
      genesisHash: TESTNET_GENESIS_HASH,
      registry: TESTNET_REGISTRY,
    });
    fc.assert(
      fc.property(
        fc.constantFrom('specVersion', 'concordium', 'acceptNamespaces', 'mandate', 'modules', 'payee'),
        fc.jsonValue({ maxDepth: 2 }),
        (field, replacement) => {
          const changed = { ...good, [field]: replacement } as Record<string, unknown>;
          const parsed = parseAdvert(changed);
          if (parsed.ok)
            expect(JSON.stringify(parsed.advert[field as keyof typeof parsed.advert])).toBe(
              JSON.stringify(replacement),
            );
          const extra = parseAdvert({ ...good, [`x${field}`]: replacement });
          expect(extra.ok).toBe(false);
        },
      ),
      fuzz(300),
    );
  });
});
