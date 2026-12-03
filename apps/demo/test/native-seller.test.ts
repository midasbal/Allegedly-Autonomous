import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import {
  NETWORK_CONFIGS,
  TESTNET_REGISTRY,
  buildAdvert,
  replay,
  verifyRecorderSignature,
  type ReceiptV2,
} from '@allegedly-autonomous/core';
import { RECEIPT_HEADER, type AccountabilityGate } from '@allegedly-autonomous/gate';
import type { RecordedCase } from '../../../packages/core/test/support/fixtures.js';
import { buildSponsoredTx, throwawayAccount } from '../../../packages/core/test/support/ccd-tx.js';
import {
  WORLD_BLOCK,
  newWorld,
  nativeReader,
  type NativeWorld,
} from '../../../packages/core/test/support/native-world.js';
import { schemaErrorsV2 } from '../../../packages/core/test/support/schema.js';
import { harness, type Harness } from '../../../packages/gate/test/support.js';
import { createFacilitatorApp, type FacilitatorLike } from '../src/facilitator.js';
import { CCD_NETWORK, NETWORK } from '../src/config.js';
import { silentLogger } from '../src/log.js';
import { createSeller } from '../src/seller.js';
import { SponsorBudget } from '../src/sponsor-budget.js';
import { untilReady } from './support.js';

// The native Concordium rail, end to end inside one process: a real seller (x402 resource server, both schemes registered), the
// real gate, and the real facilitator service in front of a stub scheme, over a constructed chain. The stub counts what
// reaches it, so a refusal can be shown never to have reached the facilitator. Transactions are made offline by the real SDK.
const TOKEN = '6b06000000000000';
const NOW = Math.floor(Date.parse(WORLD_BLOCK.slotTime) / 1000);
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};
const SETTLEMENT_HASH = 'a'.repeat(64);

const wallet = throwawayAccount();
const stranger = throwawayAccount();
const sponsor = throwawayAccount();
const receiving = throwawayAccount();
const owner = throwawayAccount();
const EVM_PAY_TO = '0x000000000000000000000000000000000000dEaD';

interface Rig {
  app: ReturnType<typeof createSeller>;
  gateHarness: Harness;
  /** Calls that reached the stub scheme behind the facilitator service. */
  reached: { verify: number; settle: number };
  budget: SponsorBudget;
  world: NativeWorld;
  cleanup(): Promise<void>;
}

const rigs: Rig[] = [];
afterEach(async () => {
  while (rigs.length > 0) await rigs.pop()!.cleanup();
});

async function startRig(
  options: { world?: Partial<NativeWorld>; budget?: { maxSettlements: number }; offers?: boolean } = {},
): Promise<Rig> {
  const world = newWorld({
    agents: { [TOKEN]: { owner: owner.address, wallet: wallet.address } },
    keys: { [wallet.address]: wallet.keys, [stranger.address]: stranger.keys },
    transactions: {
      [SETTLEMENT_HASH]: {
        hash: SETTLEMENT_HASH,
        blockHash: 'e'.repeat(64),
        finalized: true,
        success: true,
        sender: wallet.address,
        sponsor: sponsor.address,
        type: 'transfer',
        recipient: receiving.address,
        amount: '1000',
        asset: 'CCD',
        cost: '1234',
      },
    },
    ...options.world,
  });
  const reached = { verify: 0, settle: 0 };
  // the stub stands where the official scheme stands: what the facilitator service hands requests to
  const stub: FacilitatorLike = {
    getSupported: () => ({
      kinds: [
        { x402Version: 2, scheme: 'exact', network: CCD_NETWORK, extra: { feePayer: sponsor.address } },
        { x402Version: 2, scheme: 'exact', network: NETWORK, extra: { name: 'USDC', version: '2' } },
      ],
      extensions: [],
      signers: {},
    }),
    verify: async () => {
      reached.verify += 1;
      return { isValid: true, payer: wallet.address };
    },
    settle: async (_payload, requirements) => {
      reached.settle += 1;
      return {
        success: true,
        transaction: SETTLEMENT_HASH,
        network: (requirements as { network: string }).network,
        payer: wallet.address,
      };
    },
  };
  const budget = new SponsorBudget({
    maxTotalMicroCcd: 100_000n,
    maxSettlements: options.budget?.maxSettlements ?? 5,
    reservePerSettlementMicroCcd: 10_000n,
  });
  const facilitatorApp = createFacilitatorApp({
    facilitator: stub,
    log: silentLogger,
    networks: [NETWORK],
    ccd: {
      network: CCD_NETWORK,
      payToAllow: [receiving.address],
      maxAmount: 1_000_000n,
      sponsor: budget,
      worstCaseFee: async () => 10_000n,
      feeOf: async () => 1234n,
    },
  });
  const facilitatorServer = serve({ fetch: facilitatorApp.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise<void>((done) => facilitatorServer.once('listening', () => done()));
  const facilitatorUrl = `http://127.0.0.1:${(facilitatorServer.address() as AddressInfo).port}`;

  const fakeCase = { nowUnix: NOW, calls: [] } as unknown as RecordedCase;
  const gateHarness = await harness(fakeCase, {
    reader: nativeReader(world),
    trustedModules: MODULES,
    policy: {
      id: 'native-seller',
      version: '1',
      allowedNetworks: [NETWORK, CCD_NETWORK],
      mandate: 'off',
    },
  });
  const advertise = buildAdvert({
    policy: { id: 'native-seller', version: '1', allowedNetworks: [NETWORK, CCD_NETWORK] },
    paymentNetwork: NETWORK,
    genesisHash: NETWORK_CONFIGS.testnet.genesisHash,
    registry: TESTNET_REGISTRY,
    rails: [
      { kind: 'evm-exact-eip3009', network: NETWORK },
      { kind: 'ccd-exact-sponsored-v1', network: CCD_NETWORK, assets: ['CCD', 'EUDemo'] },
    ],
  });
  const app = createSeller({
    gate: gateHarness.gate as unknown as AccountabilityGate,
    store: gateHarness.store,
    payTo: EVM_PAY_TO,
    ccd: {
      network: CCD_NETWORK,
      payTo: receiving.address,
      offers: [
        { asset: 'CCD', amount: '1000' },
        ...(options.offers === false ? [] : [{ asset: 'EUDemo', amount: '10000' }]),
      ],
      maxTimeoutSeconds: 60,
    },
    advertise,
    facilitatorUrl,
    corsOrigins: [],
    trustProxyHops: 0,
    log: silentLogger,
    now: () => NOW * 1000,
    paidRoutes: { 'GET /api/ping': { price: '$0.01', description: 'test route' } },
  });
  await untilReady(app);
  const rig: Rig = {
    app,
    gateHarness,
    reached,
    budget,
    world,
    cleanup: async () => {
      await new Promise<void>((done) => facilitatorServer.close(() => done()));
      await gateHarness.cleanup();
    },
  };
  rigs.push(rig);
  return rig;
}

interface Required402 {
  accepts: {
    scheme: string;
    network: string;
    asset: string;
    amount: string;
    payTo: string;
    maxTimeoutSeconds?: number;
    extra?: Record<string, unknown>;
  }[];
  resource: unknown;
  extensions?: Record<string, { info?: { rails?: unknown[] } }>;
}
const challenge = async (rig: Rig): Promise<Required402> => {
  const response = await rig.app.request('/api/ping');
  expect(response.status).toBe(402);
  return JSON.parse(
    Buffer.from(response.headers.get('payment-required')!, 'base64').toString('utf8'),
  ) as Required402;
};

/** The header a native payer sends: its signed transaction, aimed at the CCD entry (or another asset) the seller listed. */
async function nativeHeader(
  rig: Rig,
  from: typeof wallet,
  opts: {
    asset?: string;
    token?: string | null;
    tamper?: (tx: Record<string, any>) => void;
    sponsorAddress?: string;
    nonce?: number;
    claimExtra?: Record<string, unknown>;
  } = {},
): Promise<string> {
  const required = await challenge(rig);
  const entry = required.accepts.find((a) => a.network === CCD_NETWORK && a.asset === (opts.asset ?? 'CCD'))!;
  const built = await buildSponsoredTx({
    sender: from,
    sponsor: opts.sponsorAddress ?? String(entry.extra?.['feePayer']),
    payTo: entry.payTo,
    amount: BigInt(entry.amount),
    ...((opts.asset ?? 'CCD') !== 'CCD' ? { tokenId: opts.asset! } : {}),
    expiry: NOW + 55,
    nonce: opts.nonce ?? 1,
  });
  const tx = JSON.parse(JSON.stringify(built.signedTransaction)) as Record<string, any>;
  opts.tamper?.(tx);
  const token = opts.token === undefined ? TOKEN : opts.token;
  return Buffer.from(
    JSON.stringify({
      x402Version: 2,
      resource: required.resource,
      accepted: entry,
      payload: { signedTransaction: tx },
      // the real client echoes what the seller declared (its info and schema) and adds its own fields beside them; this does the same
      extensions: {
        ...required.extensions,
        ...(token === null
          ? {}
          : {
              'allegedly-autonomous': {
                ...(required.extensions?.['allegedly-autonomous'] ?? {}),
                agentToken: token,
                ...opts.claimExtra,
              },
            }),
      },
    }),
  ).toString('base64');
}
const pay = (rig: Rig, header: string, client = 'client-a') =>
  rig.app.request('/api/ping', { headers: { 'PAYMENT-SIGNATURE': header, 'x-client': client } });

describe('the seller offers both rails', () => {
  it('lists the EVM entry and one native entry per asset, with the facilitator as fee payer, and says so in the advertisement', async () => {
    const rig = await startRig();
    const required = await challenge(rig);
    expect(required.accepts.map((a) => a.network)).toEqual([NETWORK, CCD_NETWORK, CCD_NETWORK]);
    expect(required.accepts.slice(1).map((a) => a.asset)).toEqual(['CCD', 'EUDemo']);
    const natives = required.accepts.filter((a) => a.network === CCD_NETWORK);
    for (const entry of natives) {
      expect(entry).toMatchObject({ scheme: 'exact', payTo: receiving.address, maxTimeoutSeconds: 60 });
      expect(entry.extra?.['feePayer']).toBe(sponsor.address);
    }
    expect(natives.map((e) => `${e.asset}:${e.amount}`)).toEqual(['CCD:1000', 'EUDemo:10000']);
    const rails = required.extensions?.['allegedly-autonomous']?.info?.rails;
    expect(rails).toEqual([
      { kind: 'evm-exact-eip3009', network: NETWORK },
      { kind: 'ccd-exact-sponsored-v1', network: CCD_NETWORK, assets: ['CCD', 'EUDemo'] },
    ]);
  });
});

describe('a native payment through the seller', () => {
  it('is accepted for the agent wallet, sponsored and settled, with a receipt that replays including the settlement', async () => {
    const rig = await startRig();
    const response = await pay(rig, await nativeHeader(rig, wallet));
    expect(response.status).toBe(200);
    expect(rig.reached).toEqual({ verify: 1, settle: 1 });
    const id = response.headers.get(RECEIPT_HEADER)!;
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    // the Concordium settlement hash is attached to the receipt that stands for the payment
    const stored = await (await rig.app.request(`/receipts/${id}`)).json();
    const list = (await rig.gateHarness.store.list({ limit: 10 })).map((s) => s.receipt as ReceiptV2);
    const settled = list.find((r) => r.settlement !== undefined)!;
    expect(settled.settlement).toEqual({ network: CCD_NETWORK, transactionHash: SETTLEMENT_HASH });
    expect(settled.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(settled.body.payer).toEqual({
      kind: 'ccd-account',
      address: wallet.address,
      signature: 'verified',
    });
    expect(schemaErrorsV2(settled)).toEqual([]);
    expect(await verifyRecorderSignature(settled)).toMatchObject({ present: true, ok: true });
    const report = await replay(settled, {
      reader: nativeReader(rig.world),
      recorderAccountability: false,
      trustedModules: MODULES,
    });
    expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    expect(report.checks.find((c) => c.name === 'settlement')?.result).toBe('pass');
    expect(stored).toBeDefined();
    // the sponsor's fee was read back and recorded
    expect(rig.budget.snapshot()).toMatchObject({ spentMicroCcd: '1234', settlements: 1 });
  });

  it('is accepted in a protocol-level token too (the second native entry)', async () => {
    const rig = await startRig();
    const response = await pay(rig, await nativeHeader(rig, wallet, { asset: 'EUDemo' }));
    expect(response.status).toBe(200);
    expect(rig.reached).toEqual({ verify: 1, settle: 1 });
  });
});

describe('refusals happen in the gate, before the facilitator is asked for anything', () => {
  const refused = async (rig: Rig, header: string, reason: string) => {
    const response = await pay(rig, header);
    expect(response.status).toBe(402);
    expect(JSON.stringify(await response.json())).toContain(reason);
    expect(response.headers.get(RECEIPT_HEADER)).toMatch(/^[0-9a-f]{64}$/);
    // nothing reached the facilitator's scheme: no verify, and no settle, so the sponsor submitted nothing
    expect(rig.reached).toEqual({ verify: 0, settle: 0 });
    expect(rig.budget.snapshot().settlements).toBe(0);
  };

  it('a payment that names no agent token', async () => {
    const rig = await startRig();
    await refused(rig, await nativeHeader(rig, wallet, { token: null }), 'token_claim_missing');
  });

  it('a payment from an account that is not the agent wallet', async () => {
    const rig = await startRig();
    await refused(rig, await nativeHeader(rig, stranger), 'wallet_mismatch');
  });

  it('a transaction changed after signing, whether in the amount or in a field only the signature covers', async () => {
    const rig = await startRig();
    await refused(
      rig,
      await nativeHeader(rig, wallet, { tamper: (t) => void (t.payload.amount = '1001') }),
      'amount_mismatch',
    );
    await refused(
      rig,
      await nativeHeader(rig, wallet, { tamper: (t) => void (t.header.nonce = 2), nonce: 1 }),
      'signature_mismatch',
    );
  });

  it('a sponsor other than the facilitator fee payer', async () => {
    const rig = await startRig();
    await refused(
      rig,
      await nativeHeader(rig, wallet, { sponsorAddress: stranger.address }),
      'sponsor_not_fee_payer',
    );
  });

  it('every refusal has a receipt that the schema accepts and that replays', async () => {
    const rig = await startRig();
    await pay(rig, await nativeHeader(rig, stranger));
    await pay(rig, await nativeHeader(rig, wallet, { token: null }));
    const receipts = (await rig.gateHarness.store.list({ limit: 10 })).map((s) => s.receipt as ReceiptV2);
    expect(receipts.map((r) => r.body.verdict.reason).sort()).toEqual([
      'token_claim_missing',
      'wallet_mismatch',
    ]);
    for (const receipt of receipts) {
      expect(schemaErrorsV2(receipt)).toEqual([]);
      const report = await replay(receipt, {
        reader: nativeReader(rig.world),
        recorderAccountability: false,
        trustedModules: MODULES,
      });
      expect(report.checks.filter((c) => c.result === 'fail')).toEqual([]);
    }
  });
});

describe('the sponsor budget', () => {
  it('stops the third settlement when the budget allows two, without the facilitator submitting anything', async () => {
    const rig = await startRig({ budget: { maxSettlements: 2 } });
    expect((await pay(rig, await nativeHeader(rig, wallet, { nonce: 1 }))).status).toBe(200);
    expect((await pay(rig, await nativeHeader(rig, wallet, { nonce: 2 }))).status).toBe(200);
    const third = await pay(rig, await nativeHeader(rig, wallet, { nonce: 3 }));
    expect(third.status).toBe(402);
    expect(rig.reached.settle).toBe(2);
    expect(rig.budget.snapshot()).toMatchObject({ settlements: 2, exhausted: true });
  });
});
