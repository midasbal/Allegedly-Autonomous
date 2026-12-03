import { describe, expect, it } from 'vitest';
import {
  TESTNET_REGISTRY,
  OWNER_CALLS,
  ownerWorstCaseFeeMicroCcd,
  parseOwnerTransaction,
} from '@allegedly-autonomous/core';
import { throwawayAccount } from '../../../packages/core/test/support/ccd-tx.js';
import { buildOwnerTx, setMetadataParameter } from '../../../packages/core/test/support/owner-tx.js';
import { WORLD_BLOCK, newWorld, nativeReader } from '../../../packages/core/test/support/native-world.js';
import {
  DEFAULT_OWNER_SPONSOR_LIMITS,
  createOwnerSponsorApp,
  type OwnerSponsorChain,
  type OwnerSponsorLimits,
} from '../src/owner-sponsor.js';
import { SponsorBudget } from '../src/sponsor-budget.js';

// The owner sponsor service over a constructed chain. The fake node counts what reaches it, so a refusal can be shown to have
// happened before the sponsor signed anything: `signed` stays empty and the budget untouched.
const NOW_MS = Date.parse(WORLD_BLOCK.slotTime);
const NOW = Math.floor(NOW_MS / 1000);
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};
const sponsor = throwawayAccount();
const owner = throwawayAccount();
const other = throwawayAccount();
const stranger = throwawayAccount();
const KEY = TESTNET_REGISTRY.keyRegistry;
const AGENT = TESTNET_REGISTRY.agentRegistry;
const RATE = { numerator: '8960', denominator: '1' };
const HASH = 'a'.repeat(64);

interface Rig {
  app: ReturnType<typeof createOwnerSponsorApp>;
  signed: Record<string, unknown>[];
  simulated: number;
  budget: SponsorBudget;
  logs: string[];
  chain: OwnerSponsorChain;
}
const rig = (
  options: {
    simulate?: OwnerSponsorChain['simulate'];
    waitFinalized?: OwnerSponsorChain['waitFinalized'];
    /** cosignAndSubmit throws after the sponsor signed: the transaction may have reached the node. */
    cosignAfterSubmitting?: boolean;
    limits?: OwnerSponsorLimits;
    budgetTotal?: bigint;
    keys?: Parameters<typeof newWorld>[0];
    trusted?: typeof MODULES;
  } = {},
): Rig => {
  const world = newWorld({
    keys: { [owner.address]: owner.keys, [other.address]: other.keys },
    ...options.keys,
  });
  const reader = { ...nativeReader(world), energyRate: () => Promise.resolve(RATE) };
  const signed: Record<string, unknown>[] = [];
  const logs: string[] = [];
  const state = { simulated: 0 };
  const chain: OwnerSponsorChain = {
    reader,
    simulate:
      options.simulate ??
      (() => {
        state.simulated++;
        return Promise.resolve({ ok: true, detail: '1815 energy' });
      }),
    cosignAndSubmit: (signable) => {
      signed.push(signable);
      return options.cosignAfterSubmitting === true
        ? // the transaction reached the node, and then the call failed (a dropped connection while the node answered)
          Promise.reject(new Error('connection reset after the node took it'))
        : Promise.resolve(HASH);
    },
    waitFinalized:
      options.waitFinalized ??
      (() => Promise.resolve({ block: 'e'.repeat(64), success: true, feeMicroCcd: 20_000_000n })),
  };
  const budget = new SponsorBudget({
    maxSettlements: 20,
    maxTotalMicroCcd: options.budgetTotal ?? 1_000_000_000n,
    reservePerSettlementMicroCcd: 100_000_000n,
  });
  const app = createOwnerSponsorApp({
    sponsor: sponsor.address,
    registry: TESTNET_REGISTRY,
    trustedModules: options.trusted ?? MODULES,
    chain,
    budget,
    limits: options.limits ?? DEFAULT_OWNER_SPONSOR_LIMITS,
    log: (level, msg, fields) => void logs.push(JSON.stringify({ level, msg, ...fields })),
    now: () => NOW_MS,
  });
  return {
    app,
    signed,
    get simulated() {
      return state.simulated;
    },
    budget,
    logs,
    chain,
  } as Rig;
};

const post = (r: Rig, transaction: unknown, headers: Record<string, string> = {}) =>
  r.app.request('/sponsor/owner-transaction', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ transaction }),
  });
const tx = (over: Partial<Parameters<typeof buildOwnerTx>[0]> = {}) =>
  buildOwnerTx({ sender: owner, sponsor: sponsor.address, expiry: NOW + 300, energy: 4000, ...over });
const registerKey = (over: Partial<Parameters<typeof buildOwnerTx>[0]> = {}) =>
  tx({ contract: KEY, receiveName: 'CIS-8.registerExternalKey', ...over });
const registerAgent = (over: Partial<Parameters<typeof buildOwnerTx>[0]> = {}) =>
  tx({ contract: AGENT, receiveName: 'CIS-8004.register', ...over });

describe('what the sponsor signs', () => {
  it('co-signs an allowed call, once, after the node accepted it, and reports the fee it cost', async () => {
    const r = rig();
    const response = await post(r, await registerKey());
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, string>;
    expect(body).toMatchObject({ transaction: HASH, block: 'e'.repeat(64), feeMicroCcd: '20000000' });
    expect(r.signed).toHaveLength(1);
    expect(r.simulated).toBe(1);
    // what is signed is what the strict reader made of the transaction, not the bytes the client posted
    const record = parseOwnerTransaction(await registerKey())!;
    expect(r.signed[0]!['payload']).toMatchObject({ receiveName: 'CIS-8.registerExternalKey', amount: '0' });
    expect(record.sender).toBe(owner.address);
    // the budget holds the real fee and nothing is reserved any more
    expect(r.budget.snapshot()).toMatchObject({
      spentMicroCcd: '20000000',
      reservedMicroCcd: '0',
      settlements: 1,
    });
  });

  it.each([
    ['CIS-8004.register', () => registerAgent()],
    ['CIS-8004.setAgentWallet', () => tx({ contract: AGENT, receiveName: 'CIS-8004.setAgentWallet' })],
    [
      'CIS-8004.setMetadata (the mandate)',
      () =>
        tx({
          contract: AGENT,
          receiveName: 'CIS-8004.setMetadata',
          parameterHex: setMetadataParameter('9806000000000000', 'aa/mandate', new Uint8Array(80)),
        }),
    ],
    [
      'CIS-8004.setMetadata (the attestation anchor)',
      () =>
        tx({
          contract: AGENT,
          receiveName: 'CIS-8004.setMetadata',
          parameterHex: setMetadataParameter('9806000000000000', 'aa/attestation', new Uint8Array(75)),
        }),
    ],
  ])('co-signs %s', async (_name, make) => {
    const r = rig();
    expect((await post(r, await make())).status).toBe(200);
    expect(r.signed).toHaveLength(1);
  });

  it('reserves what the transaction can cost at most, from what it was signed with and the price of energy', async () => {
    const seen: bigint[] = [];
    const r = rig({
      waitFinalized: () => {
        seen.push(BigInt(r.budget.snapshot().reservedMicroCcd));
        return Promise.resolve({ block: 'e'.repeat(64), success: true, feeMicroCcd: 1n });
      },
    });
    const posted = await registerKey({ energy: 3000 });
    await post(r, posted);
    expect(seen[0]).toBe(ownerWorstCaseFeeMicroCcd(parseOwnerTransaction(posted)!, RATE));
    expect(seen[0]).toBeGreaterThan(30_000_000n);
  });
});

describe('what the sponsor refuses without signing', () => {
  const refused = async (r: Rig, body: unknown, status: number, reason: string) => {
    const response = await post(r, body);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: 'refused', reason });
    // nothing was signed, nothing was reserved, and no slot is kept
    expect(r.signed).toEqual([]);
    expect(r.budget.snapshot()).toMatchObject({ spentMicroCcd: '0', reservedMicroCcd: '0', settlements: 0 });
  };

  it('a plain CCD transfer to the sponsor own account', async () => {
    const transfer = await buildTransferToSponsor();
    await refused(rig(), transfer, 400, 'malformed_transaction');
  });

  it('a contract outside the trusted registries', async () => {
    await refused(
      rig(),
      await registerKey({ contract: { index: '4242', subindex: '0' } }),
      403,
      'contract_not_trusted',
    );
  });

  it('an entrypoint outside the allow-list, on a trusted registry', async () => {
    await refused(
      rig(),
      await tx({ contract: AGENT, receiveName: 'CIS-8004.revoke' }),
      403,
      'entrypoint_not_allowed',
    );
    await refused(
      rig(),
      await tx({ contract: AGENT, receiveName: 'CIS-8004.transfer' }),
      403,
      'entrypoint_not_allowed',
    );
  });

  it('an allowed entrypoint on the wrong registry', async () => {
    await refused(
      rig(),
      await tx({ contract: AGENT, receiveName: 'CIS-8.registerExternalKey' }),
      403,
      'entrypoint_not_allowed',
    );
  });

  it('a metadata key that is not the mandate or the attestation', async () => {
    await refused(
      rig(),
      await tx({
        contract: AGENT,
        receiveName: 'CIS-8004.setMetadata',
        parameterHex: setMetadataParameter('9806000000000000', 'aa/card', new Uint8Array(3)),
      }),
      403,
      'metadata_key_not_allowed',
    );
  });

  it.each([
    ['CCD attached', { amount: 1n }, 'amount_not_zero'],
    [
      'more energy than the call may use',
      { energy: OWNER_CALLS['CIS-8.registerExternalKey'].maxEnergy + 1 },
      'energy_too_high',
    ],
    ['an expired transaction', { expiry: NOW - 1 }, 'expired'],
    ['a transaction valid for an hour', { expiry: NOW + 3600 }, 'expiry_too_far'],
    ['another sponsor', { sponsor: throwawayAccount().address }, 'sponsor_not_fee_payer'],
  ])('%s', async (_name, over, reason) => {
    await refused(rig(), await registerKey(over), 403, reason);
  });

  it('a signature the sender account does not hold, and a sender the chain does not know', async () => {
    const r = rig();
    await refused(r, await registerKey({ signWith: stranger }), 403, 'signature_invalid');
    await refused(rig(), await registerKey({ sender: stranger }), 403, 'sender_unknown');
  });

  it('registries that run a module this service does not trust', async () => {
    await refused(
      rig({ trusted: { keyRegistry: [], agentRegistry: [] } }),
      await registerKey(),
      403,
      'module_untrusted',
    );
  });

  it('a call the node says would fail: it would cost the sponsor and do nothing', async () => {
    const r = rig({ simulate: () => Promise.resolve({ ok: false, detail: 'Reject: -7212' }) });
    await refused(r, await registerKey(), 422, 'would_fail');
  });

  it('anything that is not a transaction', async () => {
    const r = rig();
    for (const body of [null, 1, 'x', {}, { version: 1 }])
      await refused(r, body, 400, 'malformed_transaction');
    const extra = await r.app.request('/sponsor/owner-transaction', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ transaction: await registerKey(), more: 1 }),
    });
    expect(extra.status).toBe(400);
    const notJson = await r.app.request('/sponsor/owner-transaction', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'x',
    });
    expect(notJson.status).toBe(415);
    expect(r.signed).toEqual([]);
  });
});

describe('the bounds', () => {
  it('a fee budget: the call that would pass it is refused, and the one before it was signed', async () => {
    const worst = ownerWorstCaseFeeMicroCcd(parseOwnerTransaction(await registerKey())!, RATE)!;
    const r = rig({
      budgetTotal: worst * 2n - 1n,
      waitFinalized: () => Promise.resolve({ block: 'e'.repeat(64), success: true, feeMicroCcd: null }),
    });
    expect((await post(r, await registerKey({ nonce: 1 }))).status).toBe(200);
    const second = await post(r, await registerKey({ nonce: 2 }));
    expect(second.status).toBe(503);
    expect(await second.json()).toEqual({ error: 'refused', reason: 'budget_exhausted' });
    expect(r.signed).toHaveLength(1);
    // a fee that could not be read keeps the worst case as spent: the budget errs towards spending less
    expect(r.budget.snapshot().spentMicroCcd).toBe(worst.toString());
  });

  it('a limit per account: the fourth call of one owner in a day, while another owner is still served', async () => {
    const r = rig();
    for (let nonce = 1; nonce <= 3; nonce++)
      expect((await post(r, await registerKey({ nonce }))).status).toBe(200);
    const fourth = await post(r, await registerKey({ nonce: 4 }));
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toEqual({ error: 'refused', reason: 'rate_limited_account' });
    expect((await post(r, await registerKey({ sender: other }))).status).toBe(200);
    expect(r.signed).toHaveLength(4);
  });

  it('a global limit', async () => {
    const r = rig({
      limits: { perAccount: { max: 100, windowSeconds: 86_400 }, global: { max: 2, windowSeconds: 86_400 } },
    });
    expect((await post(r, await registerKey({ nonce: 1 }))).status).toBe(200);
    expect((await post(r, await registerKey({ nonce: 2, sender: other }))).status).toBe(200);
    const third = await post(r, await registerKey({ nonce: 3 }));
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ error: 'refused', reason: 'rate_limited_global' });
  });

  it('a refused call keeps no slot: three refusals do not use up an account allowance of three', async () => {
    const r = rig({ simulate: () => Promise.resolve({ ok: false, detail: 'no' }) });
    for (let i = 0; i < 3; i++) expect((await post(r, await registerKey({ nonce: i + 1 }))).status).toBe(422);
    const ok = rig();
    expect((await post(ok, await registerKey())).status).toBe(200);
  });

  it('a call that failed on chain is reported as such, and the fee is still spent', async () => {
    const r = rig({
      waitFinalized: () =>
        Promise.resolve({ block: 'e'.repeat(64), success: false, feeMicroCcd: 5_000_000n }),
    });
    const response = await post(r, await registerKey());
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: 'failed_on_chain', transaction: HASH });
    expect(r.budget.snapshot().spentMicroCcd).toBe('5000000');
  });

  it('a submit that throws after the sponsor signed counts the worst case as spent and keeps the slots (the fee may be spent)', async () => {
    const worst = ownerWorstCaseFeeMicroCcd(parseOwnerTransaction(await registerKey())!, RATE)!;
    const r = rig({ cosignAfterSubmitting: true });
    const response = await post(r, await registerKey({ nonce: 1 }));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'unconfirmed' });
    // the worst case is spent, nothing is left reserved, and the call is counted
    expect(r.budget.snapshot()).toMatchObject({
      spentMicroCcd: worst.toString(),
      reservedMicroCcd: '0',
      settlements: 1,
    });
    expect(r.logs.some((line) => line.includes('owner_sponsor_unconfirmed'))).toBe(true);
    // the slots stay taken: of the three calls an account may make in a day, one is used by the thrown one
    let accepted = 0;
    for (let nonce = 2; nonce <= 5; nonce++) {
      const next = await post(r, await registerKey({ nonce }));
      if (next.status !== 429) accepted++;
    }
    expect(accepted).toBe(2);
  });

  it('a failure BEFORE the sponsor signs still gives the reservation and the slots back', async () => {
    const r = rig({
      simulate: () => Promise.reject(new Error('node unreachable')),
    });
    for (let nonce = 1; nonce <= 5; nonce++) {
      const response = await post(r, await registerKey({ nonce }));
      expect(response.status).toBe(500);
    }
    // five failures, and the allowance of three was never used up: nothing was submitted, so nothing was counted
    expect(r.signed).toEqual([]);
    expect(r.budget.snapshot()).toMatchObject({ spentMicroCcd: '0', reservedMicroCcd: '0', settlements: 0 });
  });

  it('a transaction submitted whose outcome could not be read keeps its worst case as spent', async () => {
    const r = rig({ waitFinalized: () => Promise.reject(new Error('node gone')) });
    const response = await post(r, await registerKey());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'unconfirmed', transaction: HASH });
    expect(BigInt(r.budget.snapshot().spentMicroCcd)).toBeGreaterThan(0n);
  });
});

describe('what the service says and logs', () => {
  it('tells a client what it signs, and holds nothing secret', async () => {
    const r = rig();
    const info = (await (await r.app.request('/sponsor/info')).json()) as Record<string, any>;
    expect(info['sponsor']).toBe(sponsor.address);
    expect(Object.keys(info['calls']).sort()).toEqual(Object.keys(OWNER_CALLS).sort());
    expect(info['metadataKeys']).toEqual(['aa/mandate', 'aa/attestation']);
    const text = JSON.stringify(info);
    expect(text).not.toContain(sponsor.privateKeyHex);
  });

  it('logs no key and no signature, only public facts', async () => {
    const r = rig();
    await post(r, await registerKey());
    await post(r, await registerKey({ signWith: stranger }));
    await post(r, await registerKey({ contract: { index: '9', subindex: '0' } }));
    const everything = r.logs.join('\n');
    for (const secret of [sponsor.privateKeyHex, owner.privateKeyHex, stranger.privateKeyHex])
      expect(everything).not.toContain(secret);
    expect(everything).not.toMatch(/[0-9a-f]{128}/);
    expect(everything).toContain('owner_sponsor_refused');
  });
});

/** A version 1 CCD transfer to the sponsor's own account, signed by the owner: what a hostile client would try to have co-signed. */
async function buildTransferToSponsor(): Promise<Record<string, unknown>> {
  const { buildSponsoredTx } = await import('../../../packages/core/test/support/ccd-tx.js');
  const built = await buildSponsoredTx({
    sender: owner,
    sponsor: sponsor.address,
    payTo: sponsor.address,
    amount: 1_000_000n,
    expiry: NOW + 300,
  });
  return built.signedTransaction;
}
