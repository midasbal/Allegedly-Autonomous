// Owner attestations end to end, with no network: a real seller app (the real gate over the RECORDED registry reads of the demo
// agent, a fresh key swapped in), a real paying agent (the real x402 client, signing for real), and the RECORDED real
// presentation made for that agent and its owner. The agent uploads the presentation and the payment names it by hash.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  buildAdvert,
  formatAnchor,
  type AttestationMode,
  type ReceiptV2,
} from '@allegedly-autonomous/core';
import { MemoryAttestationStore } from '@allegedly-autonomous/gate';
import {
  loadAttestationFixture,
  withWorld,
  worldOf,
  type AttestationWorld,
} from '../../../packages/core/test/support/attestation-world.js';
import { loadNamespaceCase } from '../../../packages/core/test/support/fixtures.js';
import { compressedOf, originalKeyOf, swapKey } from '../../../packages/core/test/support/keyswap.js';
import { RecordedChainReader } from '../../../packages/core/test/support/recorded-reader.js';
import { runAgent } from '../src/agent.js';
import { startSeller, type TestSeller } from './support.js';

const c = loadNamespaceCase('payer-migrated-now');
const fx = loadAttestationFixture();
const agentKeyHex = generatePrivateKey();
const agentAccount = privateKeyToAccount(agentKeyHex);
const callsFor = () => swapKey(c.calls, originalKeyOf(c.calls), compressedOf(agentAccount));

let dir: string;
let keyFile: string;
let presentationFile: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'allegedly-attestation-seller-'));
  keyFile = join(dir, 'agent.key');
  writeFileSync(keyFile, `${agentKeyHex}\n`, { mode: 0o600 });
  presentationFile = join(dir, 'presentation.json');
  writeFileSync(presentationFile, `${JSON.stringify(fx.presentation)}\n`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sellers: TestSeller[] = [];
afterEach(async () => {
  while (sellers.length > 0) await sellers.pop()!.cleanup();
});

/** A seller whose gate asks for an attestation (or not), over the recorded state, with the node's attestation answers set. */
async function sellerWith(mode: AttestationMode, world: Partial<AttestationWorld> = {}) {
  const attestations = new MemoryAttestationStore();
  const policy = {
    ...c.policy,
    ...(mode === 'off' ? {} : { attestation: mode, attestationRequirement: fx.requirement }),
  };
  const s = await startSeller(c as never, {
    reader: withWorld(new RecordedChainReader(callsFor()), worldOf(fx, world)),
    clock: { now: Date.now() },
    gate: { policy, attestations },
    seller: {
      attestations,
      advertise: buildAdvert({
        policy,
        paymentNetwork: 'eip155:84532',
        genesisHash: TESTNET_GENESIS_HASH,
        registry: TESTNET_REGISTRY,
      }),
    },
  });
  sellers.push(s);
  const paid: { headerChars: number }[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const payment = headers.get('payment-signature') ?? headers.get('x-payment');
    if (payment !== null) paid.push({ headerChars: payment.length });
    return Promise.resolve(s.app.request(input as Request, init));
  };
  return { s, fetch, attestations, paid };
}
const agent = (fetch: typeof globalThis.fetch, over: { attestationFile?: string } = {}) =>
  runAgent({
    url: 'http://seller.test/api/ping',
    keyFile,
    fetch,
    reader: new RecordedChainReader(callsFor()),
    ...over,
  });
const lastReceipt = async (s: TestSeller): Promise<ReceiptV2> =>
  (await s.gateHarness.store.list({ limit: 1 }))[0]!.receipt as ReceiptV2;

describe('the agent and the seller, with the policy "require"', () => {
  it('the agent uploads its presentation, the payment names it by hash, and the gate accepts it', async () => {
    const { s, fetch, attestations, paid } = await sellerWith('require');
    const outcome = await agent(fetch, { attestationFile: presentationFile });
    expect(outcome.attestation).toEqual({ sha256: fx.presentationSha256, sent: true });
    expect(await attestations.get(fx.presentationSha256)).toEqual(fx.presentation);
    // the gate let the payment through to the facilitator, which this test facilitator does not serve
    expect(s.facilitator.unexpected).toContain('POST /verify');
    const receipt = await lastReceipt(s);
    expect(receipt.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(receipt.body.decoded?.attestation?.status).toBe('valid');
    expect(receipt.attachments?.attestationPresentation).toEqual(fx.presentation);
    // the header is small: the presentation is not in it
    expect(paid).toHaveLength(1);
    expect(paid[0]!.headerChars).toBeLessThan(8 * 1024);
  });

  it('an agent with no attestation is refused attestation_required, unsettled, and the facilitator is never asked', async () => {
    const { s, fetch } = await sellerWith('require');
    const outcome = await agent(fetch);
    expect(outcome.attestation).toEqual({ sha256: null, sent: false });
    expect(outcome.ok).toBe(false);
    expect(s.facilitator.unexpected).toEqual([]);
    const receipt = await lastReceipt(s);
    expect(receipt.body.verdict).toEqual({ decision: 'refuse', reason: 'attestation_required' });
    expect(receipt.settlement).toBeUndefined();
  });

  it('a presentation that is not the anchored one is refused attestation_invalid on the hash', async () => {
    const { s, fetch } = await sellerWith('require', { anchor: formatAnchor('0'.repeat(64)) });
    await agent(fetch, { attestationFile: presentationFile });
    expect(s.facilitator.unexpected).toEqual([]);
    expect((await lastReceipt(s)).body.verdict).toEqual({
      decision: 'refuse',
      reason: 'attestation_invalid',
      detail: 'hash',
    });
  });

  it('the refusal reaches the agent in the words of the response, naming the check', async () => {
    const { fetch } = await sellerWith('require', { anchor: null });
    const outcome = await agent(fetch, { attestationFile: presentationFile });
    expect(outcome.ok).toBe(false);
    expect(JSON.stringify(outcome.body)).toContain('attestation_invalid');
  });
});

describe('the policy "record"', () => {
  it('accepts an agent with no attestation and records that there was none', async () => {
    const { s, fetch } = await sellerWith('record');
    await agent(fetch);
    expect(s.facilitator.unexpected).toContain('POST /verify');
    const receipt = await lastReceipt(s);
    expect(receipt.body.verdict.decision).toBe('accept');
    expect(receipt.body.decoded?.attestation?.status).toBe('absent');
  });

  it('accepts an agent whose attestation fails, and records the failure', async () => {
    const { s, fetch } = await sellerWith('record', { anchor: formatAnchor('0'.repeat(64)) });
    await agent(fetch, { attestationFile: presentationFile });
    expect(s.facilitator.unexpected).toContain('POST /verify');
    const receipt = await lastReceipt(s);
    expect(receipt.body.verdict.decision).toBe('accept');
    expect(receipt.body.decoded?.attestation?.status).toBe('invalid');
  });
});

describe('a seller that does not ask', () => {
  it('advertises nothing about attestations, takes no uploads, and the agent sends nothing', async () => {
    const { s, fetch, attestations } = await sellerWith('off');
    const challenge = JSON.parse(
      Buffer.from(
        (await s.app.request('/api/ping')).headers.get('payment-required') ?? '',
        'base64',
      ).toString(),
    ) as { extensions: Record<string, { info: Record<string, unknown> }> };
    expect(challenge.extensions['allegedly-autonomous']!.info).not.toHaveProperty('attestation');
    const outcome = await agent(fetch, { attestationFile: presentationFile });
    expect(outcome.attestation).toMatchObject({
      sent: false,
      why: 'the seller did not ask for an attestation',
    });
    expect(await attestations.get(fx.presentationSha256)).toBeNull();
    expect((await lastReceipt(s)).body.decoded?.attestation).toBeUndefined();
  });
});

describe('the upload endpoint', () => {
  const post = (s: TestSeller, body: string, headers: Record<string, string> = {}) =>
    s.app.request('/attestations', { method: 'POST', body, headers });

  it('keeps a presentation under the hash of its canonical bytes and returns the hash', async () => {
    const { s, attestations } = await sellerWith('require');
    // key order and spacing do not change the hash
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(fx.presentation).reverse()), null, 2);
    const response = await post(s, reordered);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ sha256: fx.presentationSha256 });
    expect(await attestations.get(fx.presentationSha256)).not.toBeNull();
  });

  it.each([
    ['not JSON', 'x', 400, 'not_json'],
    ['JSON that is not a presentation', '{"a":1}', 400, 'not_a_presentation'],
    ['an array', '[]', 400, 'not_a_presentation'],
    ['a body over 32 KB', JSON.stringify({ pad: 'x'.repeat(40_000) }), 413, 'body_too_large'],
  ])('refuses %s and keeps nothing', async (_name, body, status, error) => {
    const { s, attestations } = await sellerWith('require');
    const response = await post(s, body);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
    expect(attestations.size).toBe(0);
  });

  it('is rate limited per client: a seventh upload in a burst is turned away', async () => {
    const { s } = await sellerWith('require');
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await post(s, JSON.stringify(fx.presentation))).status);
    expect(statuses.slice(0, 6)).toEqual([201, 201, 201, 201, 201, 201]);
    expect(statuses.slice(6)).toEqual([429, 429]);
  });

  it('does not exist on a seller that keeps no attestations, and no other method is allowed', async () => {
    const { s } = await sellerWith('off');
    // the seller under test passes an attestation store to every seller; build one without it
    const bare = await startSeller(c as never, {
      reader: new RecordedChainReader(callsFor()),
      clock: { now: Date.now() },
    });
    sellers.push(bare);
    expect((await post(bare, JSON.stringify(fx.presentation))).status).toBe(405);
    expect((await s.app.request('/attestations', { method: 'PUT', body: '{}' })).status).toBe(405);
    expect((await s.app.request('/attestations', { method: 'GET' })).status).toBe(404);
    expect((await s.app.request('/other', { method: 'POST', body: '{}' })).status).toBe(405);
  });
});
