import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ccdPaymentVerdict,
  evaluateCcdPayment,
  parseSignedTransaction,
  verifyCcdSenderSignature,
  type CcdTransactionRecord,
} from '../../src/native-ccd.js';
import type { X402Requirements } from '../../src/types.js';
import { SponsorBudget } from '../../../../apps/demo/src/sponsor-budget.js';
import { buildSponsoredTx, throwawayAccount } from '../support/ccd-tx.js';
import { announce, fuzz } from '../support/fuzz.js';

announce('native.fuzz');

// Properties of the native rail's guards: the decoder never throws and only returns what it can vouch for, a payment passes the
// gate's own checks only when it is exactly what the seller asked for, no change to a signed field survives the signature
// check, and the sponsor's fee budget is never overrun by reservations.
const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const NOW = 2_000_000_000;
const sender = throwawayAccount();
const sponsor = throwawayAccount();
const seller = throwawayAccount();
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{50}$/;

const json: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  value: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    fc.constant(null),
    fc.boolean(),
    fc.integer(),
    fc.string({ maxLength: 20 }),
    fc.array(tie('value'), { maxLength: 4 }),
    fc.dictionary(
      fc.constantFrom(
        'version',
        'signatures',
        'header',
        'payload',
        'sender',
        'nonce',
        'expiry',
        'sponsor',
        'type',
        'amount',
        'toAddress',
        'account',
      ),
      tie('value'),
      { maxKeys: 5 },
    ),
  ),
})).value;

let valid: Record<string, any>;
let record: CcdTransactionRecord;
beforeAll(async () => {
  valid = (
    await buildSponsoredTx({
      sender,
      sponsor: sponsor.address,
      payTo: seller.address,
      amount: 1000n,
      expiry: NOW + 55,
    })
  ).signedTransaction;
  record = parseSignedTransaction(valid)!;
});

const requirements = (over: Partial<X402Requirements> = {}): X402Requirements => ({
  scheme: 'exact',
  network: NETWORK,
  asset: 'CCD',
  amount: '1000',
  payTo: seller.address,
  maxTimeoutSeconds: 60,
  extra: { feePayer: sponsor.address },
  ...over,
});

describe('the decoder', () => {
  it('never throws on any JSON, and every record it returns holds only canonical addresses and decimal strings', () => {
    fc.assert(
      fc.property(json, (value) => {
        const tx = parseSignedTransaction(value);
        if (tx === null) return;
        for (const a of [tx.sender, tx.sponsor, tx.toAddress]) expect(a).toMatch(BASE58);
        for (const n of [tx.nonce, tx.expiry, tx.energy, tx.numSignatures, tx.amount])
          expect(n).toMatch(/^(0|[1-9][0-9]*)$/);
        expect(tx.senderSignatures.length).toBeGreaterThan(0);
      }),
      fuzz(400),
    );
  });

  it('never throws when a valid transaction has one field replaced by arbitrary JSON, and then only accepts what it can still read', () => {
    const paths = [
      ['version'],
      ['header'],
      ['header', 'sender'],
      ['header', 'nonce'],
      ['header', 'expiry'],
      ['header', 'sponsor'],
      ['header', 'sponsor', 'account'],
      ['payload'],
      ['payload', 'type'],
      ['payload', 'toAddress'],
      ['payload', 'amount'],
      ['signatures'],
      ['signatures', 'sender'],
    ];
    fc.assert(
      fc.property(fc.constantFrom(...paths), json, (path, replacement) => {
        const copy = structuredClone(valid);
        let at: any = copy;
        for (const key of path.slice(0, -1)) at = at[key];
        at[path[path.length - 1]!] = replacement;
        const tx = parseSignedTransaction(copy);
        if (tx !== null) expect(tx.senderSignatures.length).toBeGreaterThan(0);
      }),
      fuzz(300),
    );
  });
});

describe('the payment-level checks', () => {
  it('pass only for exactly what the seller asked for: the fee payer as sponsor, the recipient, the amount, the asset, an expiry in the window', () => {
    const amount = fc.constantFrom('1000', '1001', '999', '0', '1000000000000');
    const payTo = fc.constantFrom(seller.address, sponsor.address, sender.address);
    const feePayer = fc.constantFrom(sponsor.address, sender.address, seller.address);
    const asset = fc.constantFrom('CCD', 'EUDemo', '');
    const expiry = fc.integer({ min: NOW - 5, max: NOW + 700 });
    const timeout = fc.constantFrom(undefined, 0, 30, 60, 600, 3600);
    fc.assert(
      fc.property(amount, payTo, feePayer, asset, expiry, timeout, (a, p, f, s, e, t) => {
        const tx = structuredClone(record);
        tx.expiry = String(e);
        const req = requirements({
          amount: a,
          payTo: p,
          asset: s,
          extra: { feePayer: f },
          ...(t === undefined ? { maxTimeoutSeconds: undefined } : { maxTimeoutSeconds: t }),
        });
        const payload = {
          x402Version: 2,
          payload: { signedTransaction: { ...valid, header: { ...valid['header'], expiry: e } } },
          extensions: { 'allegedly-autonomous': { agentToken: '6b06000000000000' } },
        };
        const outcome = evaluateCcdPayment(payload, req, { allowedNetworks: [NETWORK], nowUnix: NOW });
        const verdict = ccdPaymentVerdict(outcome);
        if (verdict !== null) return;
        // it passed: so every one of the seller's terms holds
        expect(f).toBe(sponsor.address);
        expect(p).toBe(seller.address);
        expect(a).toBe('1000');
        expect(s).toBe('CCD');
        expect(e).toBeGreaterThan(NOW);
        expect(e).toBeLessThanOrEqual(NOW + Math.min(600, t ?? 600));
      }),
      fuzz(600),
    );
  });

  it('never throws on arbitrary payloads and requirements, and names a token only when it is a token id', () => {
    fc.assert(
      fc.property(json, json, (payload, extra) => {
        const req = { ...requirements(), extra: extra as never };
        const outcome = evaluateCcdPayment(payload, req, { allowedNetworks: [NETWORK], nowUnix: NOW });
        const verdict = ccdPaymentVerdict(outcome);
        if (verdict === null) expect(outcome.payment.tokenClaim).toMatch(/^[0-9a-f]{16}$/);
      }),
      fuzz(300),
    );
  });
});

describe('the sender signature', () => {
  it('no change to any field the sender signed survives the check', async () => {
    const changes: [string, (t: CcdTransactionRecord, n: number) => void][] = [
      ['amount', (t, n) => void (t.amount = String(BigInt(t.amount) + BigInt(n)))],
      ['nonce', (t, n) => void (t.nonce = String(Number(t.nonce) + n))],
      ['expiry', (t, n) => void (t.expiry = String(Number(t.expiry) + n))],
      ['energy', (t, n) => void (t.energy = String(Number(t.energy) + n))],
      ['recipient', (t) => void (t.toAddress = sponsor.address)],
      ['sponsor', (t) => void (t.sponsor = seller.address)],
      ['sender', (t) => void (t.sender = seller.address)],
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...changes),
        fc.integer({ min: 1, max: 1_000_000 }),
        async ([, change], n) => {
          const t = structuredClone(record);
          change(t, n);
          expect(await verifyCcdSenderSignature(t, sender.keys)).toBe(false);
        },
      ),
      fuzz(60),
    );
  });

  it('a signature with any hex digit changed does not verify', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 127 }),
        fc.integer({ min: 1, max: 15 }),
        async (index, delta) => {
          const t = structuredClone(record);
          const sig = t.senderSignatures[0]!;
          const digit = (parseInt(sig.signature[index]!, 16) + delta) % 16;
          sig.signature = `${sig.signature.slice(0, index)}${digit.toString(16)}${sig.signature.slice(index + 1)}`;
          expect(await verifyCcdSenderSignature(t, sender.keys)).toBe(false);
        },
      ),
      fuzz(60),
    );
  });
});

describe('the sponsor fee budget', () => {
  it('reservations never carry the spend past the budget, and settlements never pass their count', () => {
    const step = fc.oneof(
      fc.constant({ op: 'reserve' as const }),
      fc.record({
        op: fc.constant('commit' as const),
        pick: fc.nat(20),
        actual: fc.option(fc.nat(100), { nil: null }),
      }),
      fc.record({ op: fc.constant('release' as const), pick: fc.nat(20) }),
    );
    fc.assert(
      fc.property(
        fc.array(step, { maxLength: 60 }),
        fc.integer({ min: 100, max: 1000 }),
        fc.integer({ min: 1, max: 8 }),
        (steps, total, count) => {
          const budget = new SponsorBudget({
            maxTotalMicroCcd: BigInt(total),
            maxSettlements: count,
            reservePerSettlementMicroCcd: 100n,
          });
          const open: { commit(a: bigint | null): void; release(): void }[] = [];
          for (const s of steps) {
            if (s.op === 'reserve') {
              const r = budget.reserve();
              if (r !== null) open.push(r);
            } else if (open.length > 0) {
              const r = open[s.pick % open.length]!;
              if (s.op === 'commit') r.commit(s.actual === null ? null : BigInt(s.actual));
              else r.release();
            }
            const snap = budget.snapshot();
            // actual costs here never exceed the reservation, so spent plus reserved never passes the total
            expect(BigInt(snap.spentMicroCcd) + BigInt(snap.reservedMicroCcd)).toBeLessThanOrEqual(
              BigInt(total),
            );
            expect(snap.settlements).toBeLessThanOrEqual(count);
          }
        },
      ),
      fuzz(300),
    );
  });
});
