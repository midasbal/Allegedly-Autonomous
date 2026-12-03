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
  presentationSha256,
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
async function sellerWith(
  mode: AttestationMode,
  world: Partial<AttestationWorld> = {},
  extra: {
    /** What the owner of each token anchored, as the upload check reads it from the chain. Default: the fixture's token. */
    anchors?: Record<string, string | null>;
    limits?: { maxEntries?: number; maxBytes?: number };
  } = {},
) {
  const attestations = new MemoryAttestationStore(extra.limits);
  const anchors = extra.anchors ?? { [fx.token]: fx.presentationSha256 };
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
      attestationAnchor: (token: string) => Promise.resolve(anchors[token] ?? null),
      // each test request says which client it is, so a flood from many clients can be made
      remoteAddress: (c) => c.req.header('x-client') ?? undefined,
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
const agent = (
  fetch: typeof globalThis.fetch,
  over: { attestationFile?: string; agentToken?: string } = {},
) =>
  runAgent({
    url: 'http://seller.test/api/ping',
    keyFile,
    fetch,
    reader: new RecordedChainReader(callsFor()),
    agentToken: fx.token,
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

  it('an agent that names the wrong token cannot upload, so its payment has no attestation: attestation_required', async () => {
    const { s, fetch, attestations } = await sellerWith('require');
    const outcome = await agent(fetch, { attestationFile: presentationFile, agentToken: '9806000000000000' });
    expect(outcome.attestation?.sent).toBe(false);
    expect(outcome.attestation?.why).toContain('did not keep the attestation (status 404)');
    expect(attestations.size).toBe(0);
    expect(s.facilitator.unexpected).toEqual([]);
    expect((await lastReceipt(s)).body.verdict).toEqual({
      decision: 'refuse',
      reason: 'attestation_required',
    });
  });

  it('an agent given an attestation file but no token does not run', async () => {
    const { fetch } = await sellerWith('require');
    await expect(agent(fetch, { attestationFile: presentationFile, agentToken: 'nope' })).rejects.toThrow(
      'needs the agent token',
    );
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

/** A second presentation-shaped value with another hash: the fixture with one character of its proof's `created` changed. */
const otherPresentation = (n: number): Record<string, unknown> => {
  const p = JSON.parse(JSON.stringify(fx.presentation)) as { proof: { created: string } };
  p.proof.created = `2026-12-03T00:00:00.00${n}Z`;
  return p;
};

describe('the upload endpoint', () => {
  const post = (s: TestSeller, body: string, token = fx.token, headers: Record<string, string> = {}) =>
    s.app.request(`/attestations/${token}`, { method: 'POST', body, headers });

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

  it('refuses a token the owner did not anchor this presentation for: the wrong token, and a token with no anchor', async () => {
    const other = '9806000000000000';
    // the owner of `other` anchored something else, and the owner of `none` anchored nothing
    const { s, attestations } = await sellerWith(
      'require',
      {},
      {
        anchors: {
          [fx.token]: fx.presentationSha256,
          [other]: presentationSha256(otherPresentation(1)),
          '1111111111111111': null,
        },
      },
    );
    const wrong = await post(s, JSON.stringify(fx.presentation), other);
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toEqual({ error: 'anchor_mismatch' });
    const none = await post(s, JSON.stringify(fx.presentation), '1111111111111111');
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: 'no_anchor' });
    const unknown = await post(s, JSON.stringify(fx.presentation), '2222222222222222');
    expect(unknown.status).toBe(404);
    expect(attestations.size).toBe(0);
    // the right token keeps it
    expect((await post(s, JSON.stringify(fx.presentation))).status).toBe(201);
  });

  it('refuses a presentation that is not the anchored one, even if it parses, and keeps nothing', async () => {
    const { s, attestations } = await sellerWith('require');
    const response = await post(s, JSON.stringify(otherPresentation(2)));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'anchor_mismatch' });
    expect(attestations.size).toBe(0);
  });

  it('refuses a token that is not a token id, and a path with no token, keeping nothing', async () => {
    const { s, attestations } = await sellerWith('require');
    for (const bad of ['nope', '6B06000000000000', '6b0600000000000', '6b060000000000000'])
      expect((await post(s, JSON.stringify(fx.presentation), bad)).status, bad).toBe(400);
    expect(
      (await s.app.request('/attestations', { method: 'POST', body: JSON.stringify(fx.presentation) }))
        .status,
    ).toBe(405);
    expect(attestations.size).toBe(0);
  });

  it('refuses new uploads when the store is full, says so, and drops nothing it already holds', async () => {
    const second = otherPresentation(3);
    const third = otherPresentation(4);
    const { s, attestations } = await sellerWith(
      'require',
      {},
      {
        limits: { maxEntries: 2 },
        anchors: {
          [fx.token]: fx.presentationSha256,
          aaaaaaaaaaaaaaaa: presentationSha256(second),
          bbbbbbbbbbbbbbbb: presentationSha256(third),
        },
      },
    );
    expect((await post(s, JSON.stringify(fx.presentation))).status).toBe(201);
    expect((await post(s, JSON.stringify(second), 'aaaaaaaaaaaaaaaa')).status).toBe(201);
    const full = await post(s, JSON.stringify(third), 'bbbbbbbbbbbbbbbb');
    expect(full.status).toBe(507);
    expect(await full.json()).toEqual({ error: 'store_full' });
    // nothing was evicted, and the third was not kept
    expect(attestations.size).toBe(2);
    expect(await attestations.get(fx.presentationSha256)).not.toBeNull();
    expect(await attestations.get(presentationSha256(second))).not.toBeNull();
    expect(await attestations.get(presentationSha256(third))).toBeNull();
    // an entry already kept is not refused again, and the seller reports it is full, in its log and its health
    expect((await post(s, JSON.stringify(fx.presentation))).status).toBe(201);
    expect(s.logs.join('\n')).toContain('attestation_store_full');
    const health = (await (await s.app.request('/health')).json()) as {
      attestations: { full: boolean; entries: number };
    };
    expect(health.attestations).toMatchObject({ full: true, entries: 2 });
  });

  it('is bounded by bytes as well as by entries', async () => {
    const { s, attestations } = await sellerWith('require', {}, { limits: { maxBytes: 100 } });
    expect((await post(s, JSON.stringify(fx.presentation))).status).toBe(507);
    expect(attestations.size).toBe(0);
  });

  it('a flood from many clients, each with its own allowance, keeps nothing that was not anchored and is stopped by the shared allowance', async () => {
    const { s, attestations } = await sellerWith('require');
    const statuses: number[] = [];
    for (let i = 0; i < 150; i++) {
      // 150 different clients, each sending a presentation-shaped value nobody anchored
      const body = JSON.stringify(otherPresentation(i % 10));
      statuses.push(
        (await post(s, body, fx.token, { 'x-client': `10.0.${Math.floor(i / 200)}.${i % 200}` })).status,
      );
    }
    expect(attestations.size).toBe(0);
    // the first 60 reach the check and are refused on the anchor; the shared allowance turns the rest away before any chain read
    expect(statuses.slice(0, 60).every((x) => x === 403)).toBe(true);
    expect(statuses.slice(60).every((x) => x === 429)).toBe(true);
  });

  it('a flood of anchored entries fills the store to its cap and no further', async () => {
    const entries = Array.from({ length: 20 }, (_, i) => ({
      token: i.toString(16).padStart(16, '0'),
      p: otherPresentation(i % 10),
    }));
    // twenty tokens, each anchored to a presentation; ten distinct presentations, so ten distinct entries at most
    const anchors: Record<string, string> = {};
    for (const e of entries) anchors[e.token] = presentationSha256(e.p);
    const { s, attestations } = await sellerWith('require', {}, { limits: { maxEntries: 5 }, anchors });
    const statuses: number[] = [];
    for (const [i, e] of entries.entries())
      statuses.push((await post(s, JSON.stringify(e.p), e.token, { 'x-client': `10.1.0.${i}` })).status);
    expect(attestations.size).toBe(5);
    expect(statuses.filter((x) => x === 201).length).toBeGreaterThanOrEqual(5);
    expect(statuses).toContain(507);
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
