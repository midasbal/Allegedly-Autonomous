// The x402 extension "allegedly-autonomous" end to end, with no network: a real seller app (the real gate, over RECORDED registry
// reads of the demo agent, with a fresh signing key swapped into the recorded bytes), a real paying agent (the real x402 client,
// signing for real), and a test facilitator that serves only /supported and counts anything else.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { x402ResourceServer } from '@x402/core/server';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  buildAdvert,
  type AccountabilityAdvert,
} from '@allegedly-autonomous/core';
import { accountabilityExtension } from '@allegedly-autonomous/gate';
import { compressedOf, originalKeyOf, swapKey } from '../../../packages/core/test/support/keyswap.js';
import { loadRecordedCase, type RecordedCase } from '../../../packages/core/test/support/fixtures.js';
import {
  RecordedChainReader,
  type RecordedCall,
} from '../../../packages/core/test/support/recorded-reader.js';
import { testPolicy } from '../../../packages/gate/test/support.js';
import { runAgent } from '../src/agent.js';
import { startSeller, type TestSeller } from './support.js';

const accountable = loadRecordedCase('accountable');
const revoked = loadRecordedCase('key-revoked');
// One throwaway key, made for this test only. The recordings are swapped to it, so it resolves to the recorded agent.
const agentKeyHex = generatePrivateKey();
const agentAccount = privateKeyToAccount(agentKeyHex);
const callsFor = (c: RecordedCase): RecordedCall[] =>
  swapKey(c.calls, originalKeyOf(c.calls), compressedOf(agentAccount));
const advert = (over: Partial<AccountabilityAdvert> = {}): AccountabilityAdvert => ({
  ...buildAdvert({
    policy: testPolicy,
    paymentNetwork: 'eip155:84532',
    genesisHash: TESTNET_GENESIS_HASH,
    registry: TESTNET_REGISTRY,
  }),
  ...over,
});

let dir: string;
let keyFile: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'allegedly-extension-'));
  keyFile = join(dir, 'agent.key');
  writeFileSync(keyFile, `${agentKeyHex}\n`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sellers: TestSeller[] = [];
afterEach(async () => {
  while (sellers.length > 0) await sellers.pop()!.cleanup();
});

/** A seller over the recorded state of `c` (with the agent key swapped in), with or without the extension. */
async function sellerFor(c: RecordedCase, advertise: AccountabilityAdvert | undefined) {
  const s = await startSeller(c, {
    reader: new RecordedChainReader(callsFor(c)),
    // payments are signed with the real clock, so the gate's clock is the real one too (the chain reads are recorded)
    clock: { now: Date.now() },
    seller: { ...(advertise ? { advertise } : {}) },
  });
  sellers.push(s);
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    requests.push(headers.has('payment-signature') || headers.has('x-payment') ? 'paid' : 'unpaid');
    return Promise.resolve(s.app.request(input as Request, init));
  };
  return { s, fetch, requests };
}

/** The agent, paying from the key the recordings were swapped to. */
function agent(fetch: typeof globalThis.fetch, c: RecordedCase, over: { preflight?: 'auto' | 'skip' } = {}) {
  return runAgent({
    url: 'http://seller.test/api/ping',
    keyFile,
    fetch,
    reader: new RecordedChainReader(callsFor(c)),
    ...over,
  });
}

const declaredIn = (response: Response): Record<string, any> => {
  const header = response.headers.get('payment-required');
  expect(header).not.toBeNull();
  return JSON.parse(Buffer.from(header!, 'base64').toString('utf8')) as Record<string, any>;
};

describe('what the seller advertises', () => {
  it('puts the policy at extensions["allegedly-autonomous"], as an info and its schema', async () => {
    const { s } = await sellerFor(accountable, advert());
    const required = declaredIn(await s.app.request('/api/ping'));
    const ext = required['extensions'][ACCOUNTABILITY_EXTENSION_KEY];
    expect(ext.info).toEqual(advert());
    expect(ext.info.payee).toBeNull();
    expect(ext.schema.required).toContain('acceptNamespaces');
    expect(Object.keys(required['extensions'])).toEqual([ACCOUNTABILITY_EXTENSION_KEY]);
  });

  it('never changes the payment: payTo, amount, scheme, network and every other field of `accepts` are what they are without it', async () => {
    const without = declaredIn(await (await sellerFor(accountable, undefined)).s.app.request('/api/ping'));
    const withExt = declaredIn(await (await sellerFor(accountable, advert())).s.app.request('/api/ping'));
    expect(withExt['accepts']).toEqual(without['accepts']);
    expect(withExt['accepts'][0]).toMatchObject({
      scheme: 'exact',
      network: 'eip155:84532',
      payTo: accountable.requirements.payTo,
      amount: '10000',
    });
    // nothing else in the challenge moved either, apart from the extensions themselves
    const { extensions: _a, ...restWith } = withExt;
    const { extensions: _b, ...restWithout } = without;
    expect(restWith).toEqual(restWithout);
    expect(without['extensions']).toBeUndefined();
  });

  it("is static: two responses carry the same advertisement, and a client echo of it passes the seller's echo validation", async () => {
    const { s } = await sellerFor(accountable, advert());
    const first = declaredIn(await s.app.request('/api/ping'));
    const second = declaredIn(await s.app.request('/api/ping'));
    expect(first['extensions']).toEqual(second['extensions']);

    const server = new x402ResourceServer().registerExtension(accountabilityExtension());
    const required = first as never;
    const payload = (extensions: unknown) =>
      ({ x402Version: 2, accepted: first['accepts'][0], payload: {}, extensions }) as never;
    // echoed exactly, or not echoed at all: valid
    expect(server.validateExtensions(required, payload(first['extensions']))).toEqual({ valid: true });
    expect(server.validateExtensions(required, payload(undefined))).toEqual({ valid: true });
    // echoed with a changed field: invalid, so no field is silently dynamic
    const changes: [string, (e: any) => void][] = [
      // the seller under test advertises mandate "off", so the changed echo says "require"
      ['mandate', (e) => void (e[ACCOUNTABILITY_EXTENSION_KEY].info.mandate = 'require')],
      [
        'acceptNamespaces',
        (e) => void (e[ACCOUNTABILITY_EXTENSION_KEY].info.acceptNamespaces = ['eip155:1']),
      ],
      ['modules', (e) => void (e[ACCOUNTABILITY_EXTENSION_KEY].info.modules = 'record')],
      [
        'agentRegistry',
        (e) => void (e[ACCOUNTABILITY_EXTENSION_KEY].info.concordium.agentRegistry.index = '1'),
      ],
      ['specVersion', (e) => void (e[ACCOUNTABILITY_EXTENSION_KEY].info.specVersion = '2')],
      [
        'payee',
        (e) =>
          void (e[ACCOUNTABILITY_EXTENSION_KEY].info.payee = '0x1111111111111111111111111111111111111111'),
      ],
    ];
    for (const [name, change] of changes) {
      const echoed = structuredClone(first['extensions']);
      change(echoed);
      expect(server.validateExtensions(required, payload(echoed)), name).toMatchObject({
        valid: false,
        invalidReason: 'extension_echo_mismatch',
      });
    }
    expect(accountabilityExtension().dynamicInfoFields).toEqual([]);
  });
});

describe('a seller without the extension, and an agent without the preflight', () => {
  it('a seller with no extension advertises nothing, and the agent (preflight on) notes that and carries on to pay', async () => {
    const { s, fetch, requests } = await sellerFor(accountable, undefined);
    const outcome = await agent(fetch, accountable);
    expect(outcome.preflight).toMatchObject({ mode: 'auto', advertised: false, ran: false, refused: false });
    // the agent signed and sent the payment, the gate took it, and it went on to the facilitator, which is the test one
    expect(requests).toEqual(['unpaid', 'paid']);
    expect(s.facilitator.unexpected.some((u) => u.includes('/verify'))).toBe(true);
  });

  it('an agent that skips the preflight pays a seller that advertises, exactly as before', async () => {
    const { s, fetch, requests } = await sellerFor(accountable, advert());
    const outcome = await agent(fetch, accountable, { preflight: 'skip' });
    expect(outcome.preflight).toMatchObject({ mode: 'skip', advertised: false, ran: false, refused: false });
    expect(requests).toEqual(['unpaid', 'paid']);
    expect(s.facilitator.unexpected.some((u) => u.includes('/verify'))).toBe(true);
  });

  it('an agent that skips the preflight is refused by the gate when its key is revoked, with a receipt, before the facilitator', async () => {
    const { s, fetch, requests } = await sellerFor(revoked, advert());
    const outcome = await agent(fetch, revoked, { preflight: 'skip' });
    expect(outcome).toMatchObject({ ok: false, status: 402 });
    expect(JSON.stringify(outcome.body)).toContain('key_revoked');
    expect(outcome.receiptId).toMatch(/^[0-9a-f]{64}$/);
    expect(requests).toEqual(['unpaid', 'paid']);
    expect(s.facilitator.unexpected).toEqual([]);
  });
});

describe('the preflight', () => {
  it('passes an accountable agent, records what it read, and the payment then goes on', async () => {
    const { s, fetch, requests } = await sellerFor(accountable, advert());
    const outcome = await agent(fetch, accountable);
    expect(outcome.preflight).toMatchObject({
      mode: 'auto',
      advertised: true,
      ran: true,
      refused: false,
      verdict: { decision: 'accept', reason: 'accountable' },
    });
    expect(outcome.preflight.block?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(requests).toEqual(['unpaid', 'paid']);
    expect(s.facilitator.unexpected.some((u) => u.includes('/verify'))).toBe(true);
  });

  it("refuses to sign when the seller's gate would refuse, says why, and nothing is sent: the seller sees one unpaid request and the facilitator nothing", async () => {
    const { s, fetch, requests } = await sellerFor(revoked, advert());
    const outcome = await agent(fetch, revoked);
    expect(outcome).toMatchObject({ ok: false, status: 0, receiptId: null, settlement: null });
    expect(outcome.body).toEqual({ error: 'preflight_refused', reason: 'aa_not_accountable:key_revoked' });
    expect(outcome.preflight).toMatchObject({
      advertised: true,
      ran: true,
      refused: true,
      verdict: { decision: 'refuse', reason: 'key_revoked' },
    });
    // the whole exchange was the unpaid request: no payment header was ever made, so nothing was signed or sent
    expect(requests).toEqual(['unpaid']);
    expect(s.facilitator.unexpected).toEqual([]);
    expect((await s.gateHarness.store.list({ limit: 10 })).length).toBe(0);
  });

  it("its refusal is the gate's verdict on the same state: skipping the preflight on the same state gives the same reason", async () => {
    const preflightRun = await (async () => {
      const { fetch } = await sellerFor(revoked, advert());
      return agent(fetch, revoked);
    })();
    const gateRun = await (async () => {
      const { fetch } = await sellerFor(revoked, advert());
      return agent(fetch, revoked, { preflight: 'skip' });
    })();
    expect((preflightRun.body as { reason: string }).reason).toBe((gateRun.body as { error: string }).error);
  });

  it('does not run when the advertisement is for other registries than the agent trusts, and the payment goes on to the gate', async () => {
    const other = advert({
      concordium: { ...advert().concordium, agentRegistry: { index: '99999', subindex: '0' } },
    });
    const { fetch, requests } = await sellerFor(revoked, other);
    const outcome = await agent(fetch, revoked);
    expect(outcome.preflight).toMatchObject({ advertised: true, ran: false, refused: false });
    expect(outcome.preflight.why).toContain('other registries');
    // the gate is still the enforcement
    expect(requests).toEqual(['unpaid', 'paid']);
    expect(outcome.status).toBe(402);
  });

  it('does not act on an advertisement it cannot read, and the payment goes on', async () => {
    const { fetch, requests } = await sellerFor(accountable, { ...advert(), specVersion: '2' } as never);
    const outcome = await agent(fetch, accountable);
    expect(outcome.preflight).toMatchObject({ advertised: true, ran: false, refused: false });
    expect(outcome.preflight.why).toContain('version');
    expect(requests).toEqual(['unpaid', 'paid']);
  });

  it('does not stop a payment because the chain could not be read: the gate is the enforcement', async () => {
    const { fetch, requests } = await sellerFor(accountable, advert());
    const outcome = await runAgent({
      url: 'http://seller.test/api/ping',
      keyFile,
      fetch,
      reader: new RecordedChainReader([]),
    });
    expect(outcome.preflight).toMatchObject({ advertised: true, ran: false, refused: false });
    expect(outcome.preflight.why).toContain('could not read the chain');
    expect(requests).toEqual(['unpaid', 'paid']);
  });
});
