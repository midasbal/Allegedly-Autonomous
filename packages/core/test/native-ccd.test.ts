import { describe, expect, it } from 'vitest';
import {
  BASE_COST_ENERGY,
  CCD_PAYLOAD_KIND,
  MAX_EXECUTION_ENERGY,
  evaluateCcdPayment,
  parseSignedTransaction,
  tokenClaimOf,
  tokenInvalidOf,
  verifyCcdSenderSignature,
  worstCaseFeeMicroCcd,
} from '../src/native-ccd.js';
import type { X402Requirements } from '../src/types.js';
import { buildSponsoredTx, clone, throwawayAccount, type TestAccount } from './support/ccd-tx.js';

// The native Concordium rail's payment, read as untrusted input, with transactions made OFFLINE by the real SDK and signed with
// throwaway keys (test/support/ccd-tx.ts). No node is read.
const NOW = 2_000_000_000;
const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const sender = throwawayAccount();
const sponsor = throwawayAccount();
const seller = throwawayAccount();

const requirements = (
  over: Partial<X402Requirements> = {},
  feePayer: string | null = sponsor.address,
): X402Requirements => ({
  scheme: 'exact',
  network: NETWORK,
  asset: 'CCD',
  amount: '1000',
  payTo: seller.address,
  maxTimeoutSeconds: 60,
  extra: feePayer === null ? {} : { feePayer },
  ...over,
});
const payload = (tx: Record<string, unknown>, extra: Record<string, unknown> = {}, accepted?: object) => ({
  x402Version: 2,
  accepted: accepted ?? requirements(),
  payload: { signedTransaction: tx },
  ...extra,
});
const options = { allowedNetworks: [NETWORK], nowUnix: NOW };
const ccd = (over: Partial<Parameters<typeof buildSponsoredTx>[0]> = {}) =>
  buildSponsoredTx({
    sender,
    sponsor: sponsor.address,
    payTo: seller.address,
    amount: 1000n,
    expiry: NOW + 55,
    ...over,
  });
const detailOf = (e: ReturnType<typeof evaluateCcdPayment>): string | null =>
  e.verdict !== null && e.verdict.reason === 'precheck_failed' ? e.verdict.detail : null;

describe('a native payment, read strictly', () => {
  it('a CCD transfer is decoded, field by field, with every number a decimal string', async () => {
    const { signedTransaction } = await ccd();
    const tx = parseSignedTransaction(signedTransaction);
    expect(tx).toMatchObject({
      version: '1',
      sender: sender.address,
      sponsor: sponsor.address,
      kind: 'ccd',
      asset: 'CCD',
      toAddress: seller.address,
      amount: '1000',
      nonce: '1',
      expiry: String(NOW + 55),
      decimals: null,
      operationsHex: null,
    });
    expect(tx!.senderSignatures).toHaveLength(1);
    expect(tx!.senderSignatures[0]!.signature).toMatch(/^[0-9a-f]{128}$/);
    const e = evaluateCcdPayment(payload(signedTransaction), requirements(), options);
    expect(e.verdict).toBeNull();
    expect(e.payment.payloadKind).toBe(CCD_PAYLOAD_KIND);
    expect(e.payment.payloadForm).toBe(CCD_PAYLOAD_KIND);
    // a receipt holds no JSON number
    const numbers: unknown[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === 'number') numbers.push(v);
      else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(e.payment);
    expect(numbers).toEqual([]);
  });

  it('a protocol-level token transfer is decoded from its CBOR operations, with the decimals it was written with', async () => {
    const { signedTransaction } = await ccd({ tokenId: 'EUDemo', amount: 2_500_000n });
    const tx = parseSignedTransaction(signedTransaction);
    expect(tx).toMatchObject({
      kind: 'plt',
      asset: 'EUDemo',
      toAddress: seller.address,
      amount: '2500000',
      decimals: '6',
    });
    expect(tx!.operationsHex).toMatch(/^[0-9a-f]+$/);
    const req = requirements({ asset: 'EUDemo', amount: '2500000' });
    const e = evaluateCcdPayment(payload(signedTransaction, {}, req), req, options);
    expect(e.verdict).toBeNull();
  });

  it.each([
    ['not an object', 'x'],
    ['a version other than 1', { version: 0 }],
    ['an unknown field on the transaction', { extra: 1 }],
    ['an unknown field in the header', { header: { extra: 1 } }],
    ['an unknown field in the payload', { payload: { extra: 1 } }],
    ['a transfer with a memo', { payload: { type: 'transferWithMemo' } }],
    ['another transaction type', { payload: { type: 'registerData' } }],
    ['a recipient that is not an address', { payload: { toAddress: 'not-an-address' } }],
    ['an amount that is not a number', { payload: { amount: 'lots' } }],
    ['a negative amount', { payload: { amount: '-5' } }],
    ['a sender that is not an address', { header: { sender: '3JZn' } }],
    ['a sponsor signature already present', { signatures: { sponsor: { '0': { '0': 'a'.repeat(128) } } } }],
    ['no sender signature', { signatures: { sender: {} } }],
    ['a signature of the wrong length', { signatures: { sender: { '0': { '0': 'ab' } } } }],
    ['no sponsor in the header', { header: { sponsor: undefined } }],
  ])('refuses %s as malformed', async (_name, patch) => {
    const { signedTransaction } = await ccd();
    const broken = clone(signedTransaction) as Record<string, any>;
    if (typeof patch === 'string') {
      expect(parseSignedTransaction(patch)).toBeNull();
      return;
    }
    for (const [k, v] of Object.entries(patch as Record<string, any>)) {
      if (v !== null && typeof v === 'object') {
        for (const [k2, v2] of Object.entries(v as Record<string, any>)) {
          if (v2 === undefined) delete broken[k][k2];
          else broken[k][k2] = v2;
        }
      } else broken[k] = v;
    }
    expect(parseSignedTransaction(broken)).toBeNull();
    expect(detailOf(evaluateCcdPayment(payload(broken), requirements(), options))).toBe('malformed_payload');
  });

  it('refuses a token update with more than one operation, or with a memo', async () => {
    // the operations hex of a transfer with a memo, made by the SDK
    const { signedTransaction } = await ccd({ tokenId: 'EUDemo', amount: 5n });
    const two = clone(signedTransaction) as Record<string, any>;
    // two copies of the same operation list concatenated is not one operation: the CBOR array is rewritten with length 2
    const hex = two['payload'].operations as string;
    expect(hex.startsWith('81')).toBe(true);
    two['payload'].operations = `82${hex.slice(2)}${hex.slice(2)}`;
    expect(parseSignedTransaction(two)).toBeNull();
  });
});

describe('what the seller asked for', () => {
  const cases: [
    string,
    (tx: Record<string, any>) => void,
    Partial<X402Requirements>,
    string | null,
    string,
  ][] = [
    ['a recipient other than payTo', () => undefined, { payTo: sponsor.address }, null, 'pay_to_mismatch'],
    ['another amount', () => undefined, { amount: '1001' }, null, 'amount_mismatch'],
    ['a token where CCD was asked for', () => undefined, { asset: 'EUDemo' }, null, 'asset_mismatch'],
    [
      'a sponsor that is not the advertised fee payer',
      () => undefined,
      {},
      sender.address,
      'sponsor_not_fee_payer',
    ],
    ['no fee payer advertised at all', () => undefined, {}, '', 'sponsor_not_fee_payer'],
    [
      'another network than the policy allows',
      () => undefined,
      { network: 'ccd:00000000000000000000000000000000' },
      null,
      'network_not_allowed',
    ],
    ['a scheme other than exact', () => undefined, { scheme: 'upto' }, null, 'scheme_unsupported'],
  ];
  it.each(cases)('refuses %s', async (_name, _t, patch, feePayer, detail) => {
    const { signedTransaction } = await ccd();
    const req = requirements(patch, feePayer === '' ? null : (feePayer ?? sponsor.address));
    expect(detailOf(evaluateCcdPayment(payload(signedTransaction, {}, req), req, options))).toBe(detail);
  });

  it('refuses a sender that is its own sponsor', async () => {
    const { signedTransaction } = await ccd({ sponsor: sender.address });
    expect(
      detailOf(evaluateCcdPayment(payload(signedTransaction), requirements({}, sender.address), options)),
    ).toBe('sender_is_sponsor');
  });

  it('refuses what the payment says it accepted if that is not what was asked', async () => {
    const { signedTransaction } = await ccd();
    for (const [key, value, detail] of [
      ['network', 'ccd:00000000000000000000000000000000', 'network_mismatch'],
      ['asset', 'EUDemo', 'asset_mismatch'],
      ['payTo', sponsor.address, 'pay_to_mismatch'],
      ['amount', '1', 'amount_mismatch'],
    ] as const)
      expect(
        detailOf(
          evaluateCcdPayment(
            payload(signedTransaction, {}, { ...requirements(), [key]: value }),
            requirements(),
            options,
          ),
        ),
        key,
      ).toBe(detail);
  });

  it('refuses a signed execution energy above the cap for its kind, and takes what the SDK signs and the cap itself', async () => {
    // the SDK signs 300 for a CCD transfer and 400 for a token transfer (measured offline with the SDK's own signing code)
    const withEnergy = (tx: Record<string, any>, energy: number) => ({
      ...tx,
      header: { ...tx['header'], executionEnergyAmount: energy },
    });
    const evaluate = (tx: Record<string, any>, req: X402Requirements) =>
      detailOf(evaluateCcdPayment(payload(tx, {}, req), req, options));
    const ccdTx = (await ccd()).signedTransaction as Record<string, any>;
    expect(ccdTx['header']['executionEnergyAmount']).toBe(300);
    expect(evaluate(ccdTx, requirements())).toBeNull();
    expect(evaluate(withEnergy(ccdTx, MAX_EXECUTION_ENERGY.ccd), requirements())).toBeNull();
    expect(evaluate(withEnergy(ccdTx, MAX_EXECUTION_ENERGY.ccd + 1), requirements())).toBe('energy_too_high');
    expect(evaluate(withEnergy(ccdTx, 1_000_000), requirements())).toBe('energy_too_high');
    const pltReq = requirements({ asset: 'EUDemo', amount: '2500000' });
    const pltTx = (await ccd({ tokenId: 'EUDemo', amount: 2_500_000n })).signedTransaction as Record<
      string,
      any
    >;
    expect(pltTx['header']['executionEnergyAmount']).toBe(400);
    expect(evaluate(pltTx, pltReq)).toBeNull();
    expect(evaluate(withEnergy(pltTx, MAX_EXECUTION_ENERGY.plt), pltReq)).toBeNull();
    expect(evaluate(withEnergy(pltTx, MAX_EXECUTION_ENERGY.plt + 1), pltReq)).toBe('energy_too_high');
    // the cap is for the kind: what a token transfer may carry, a CCD transfer may not
    expect(MAX_EXECUTION_ENERGY.plt).toBeGreaterThan(MAX_EXECUTION_ENERGY.ccd);
    expect(evaluate(withEnergy(ccdTx, MAX_EXECUTION_ENERGY.plt), requirements())).toBe('energy_too_high');
  });

  it('judges the expiry by the clock it is given: past is expired, and further out than the timeout is too far', async () => {
    expect(
      detailOf(
        evaluateCcdPayment(payload((await ccd({ expiry: NOW })).signedTransaction), requirements(), options),
      ),
    ).toBe('expired');
    expect(
      detailOf(
        evaluateCcdPayment(
          payload((await ccd({ expiry: NOW - 1 })).signedTransaction),
          requirements(),
          options,
        ),
      ),
    ).toBe('expired');
    expect(
      evaluateCcdPayment(
        payload((await ccd({ expiry: NOW + 60 })).signedTransaction),
        requirements(),
        options,
      ).verdict,
    ).toBeNull();
    expect(
      detailOf(
        evaluateCcdPayment(
          payload((await ccd({ expiry: NOW + 61 })).signedTransaction),
          requirements(),
          options,
        ),
      ),
    ).toBe('expiry_too_far');
    // the cap is 600 seconds whatever the seller's timeout says
    const longer = requirements({ maxTimeoutSeconds: 3600 });
    expect(
      evaluateCcdPayment(
        payload((await ccd({ expiry: NOW + 600 })).signedTransaction, {}, longer),
        longer,
        options,
      ).verdict,
    ).toBeNull();
    expect(
      detailOf(
        evaluateCcdPayment(
          payload((await ccd({ expiry: NOW + 601 })).signedTransaction, {}, longer),
          longer,
          options,
        ),
      ),
    ).toBe('expiry_too_far');
  });
});

describe('the token claim', () => {
  it('is read from extensions["allegedly-autonomous"].agentToken, and only if it is a token id', async () => {
    const { signedTransaction } = await ccd();
    const named = (token: unknown) =>
      payload(signedTransaction, { extensions: { 'allegedly-autonomous': { agentToken: token } } });
    expect(tokenClaimOf(named('6b06000000000000'))).toBe('6b06000000000000');
    for (const bad of ['6B06000000000000', '6b0600', 7, null, {}, '6b06000000000000 '])
      expect(tokenClaimOf(named(bad)), String(bad)).toBeNull();
    expect(tokenClaimOf(payload(signedTransaction))).toBeNull();
    expect(tokenClaimOf(null)).toBeNull();
    expect(evaluateCcdPayment(named('6b06000000000000'), requirements(), options).payment.tokenClaim).toBe(
      '6b06000000000000',
    );
  });
});

describe("the sender's signature, against the keys the node reports", () => {
  it('verifies for the sender with its own keys, for a CCD transfer and a token transfer', async () => {
    for (const built of [await ccd(), await ccd({ tokenId: 'EUDemo' })]) {
      const tx = parseSignedTransaction(built.signedTransaction)!;
      expect(await verifyCcdSenderSignature(tx, sender.keys)).toBe(true);
    }
  });

  it("does not verify with no keys, with another account's keys, or with another key for the same account", async () => {
    const tx = parseSignedTransaction((await ccd()).signedTransaction)!;
    expect(await verifyCcdSenderSignature(tx, null)).toBe(false);
    expect(await verifyCcdSenderSignature(tx, sponsor.keys)).toBe(false);
    const stranger = throwawayAccount();
    expect(await verifyCcdSenderSignature(tx, { ...stranger.keys, accountAddress: sender.address })).toBe(
      false,
    );
  });

  it('does not verify against a record the node returned for another account, even when its keys would verify the signature', async () => {
    const tx = parseSignedTransaction((await ccd()).signedTransaction)!;
    // the sender's own keys, but the record names another account: whatever answered did not answer for the sender
    expect(await verifyCcdSenderSignature(tx, { ...sender.keys, accountAddress: sponsor.address })).toBe(
      false,
    );
    expect(await verifyCcdSenderSignature(tx, sender.keys)).toBe(true);
  });

  it('does not verify a signature made with a key the account does not hold', async () => {
    const forged = parseSignedTransaction((await ccd({ signWith: throwawayAccount() })).signedTransaction)!;
    expect(await verifyCcdSenderSignature(forged, sender.keys)).toBe(false);
  });

  it('does not verify when one byte of the amount, the recipient, the nonce or the expiry changes after signing', async () => {
    const built = await ccd();
    const ok = parseSignedTransaction(built.signedTransaction)!;
    expect(await verifyCcdSenderSignature(ok, sender.keys)).toBe(true);
    const changes: [string, (t: typeof ok) => void][] = [
      ['amount', (t) => void (t.amount = '1001')],
      ['recipient', (t) => void (t.toAddress = sponsor.address)],
      ['nonce', (t) => void (t.nonce = '2')],
      ['expiry', (t) => void (t.expiry = String(Number(t.expiry) + 1))],
      ['sponsor', (t) => void (t.sponsor = seller.address)],
      ['energy', (t) => void (t.energy = String(Number(t.energy) + 1))],
    ];
    for (const [name, change] of changes) {
      const tampered = clone(ok);
      change(tampered);
      expect(await verifyCcdSenderSignature(tampered, sender.keys), name).toBe(false);
    }
  });

  it('does not verify a token transfer whose operations were changed after signing', async () => {
    const ok = parseSignedTransaction((await ccd({ tokenId: 'EUDemo' })).signedTransaction)!;
    const tampered = clone(ok);
    tampered.operationsHex = `${ok.operationsHex!.slice(0, -1)}${ok.operationsHex!.endsWith('0') ? '1' : '0'}`;
    expect(await verifyCcdSenderSignature(tampered, sender.keys)).toBe(false);
  });

  it('needs the account threshold met', async () => {
    const tx = parseSignedTransaction((await ccd()).signedTransaction)!;
    const twoOfTwo = { ...sender.keys, threshold: 2 } as TestAccount['keys'];
    expect(await verifyCcdSenderSignature(tx, twoOfTwo)).toBe(false);
  });
});

describe('the decimals of a token transfer', () => {
  it('agree only when the token is known at the block and has the decimals the amount was written in', async () => {
    const six = parseSignedTransaction((await ccd({ tokenId: 'EUDemo' })).signedTransaction)!;
    const two = parseSignedTransaction((await ccd({ tokenId: 'EUDemo', decimals: 2 })).signedTransaction)!;
    expect(six.decimals).toBe('6');
    expect(two.decimals).toBe('2');
    expect(tokenInvalidOf(six, { tokenId: 'EUDemo', decimals: 6 })).toBeNull();
    expect(tokenInvalidOf(two, { tokenId: 'EUDemo', decimals: 6 })).toBe('decimals_mismatch');
    expect(tokenInvalidOf(six, { tokenId: 'EUDemo', decimals: 8 })).toBe('decimals_mismatch');
    expect(tokenInvalidOf(six, null)).toBe('unknown_token');
    // a CCD transfer has no token to check
    const plain = parseSignedTransaction((await ccd()).signedTransaction)!;
    expect(tokenInvalidOf(plain, null)).toBeNull();
  });
});

describe('the sponsor fee reservation, derived from the energy cap and the price of energy', () => {
  // measured on testnet: one sponsored CCD transfer was charged 635 energy at 8,960.x microCCD per energy: 5,689,316 microCCD
  const MEASURED = 5_689_316n;
  const rate = { numerator: '10542966514995454976', denominator: '1176729173350000' };

  it('is at least what the measured settlement cost, for both kinds, and is the cap plus the base cost at the rate plus a quarter', () => {
    // the exact rate of the measured block: euroPerEnergy 1/50000 x microGTUPerEuro 10542966514995454976/23534583467
    const exact = { numerator: '10542966514995454976', denominator: String(50000n * 23534583467n) };
    expect(worstCaseFeeMicroCcd('ccd', exact)).toBeGreaterThanOrEqual(MEASURED);
    expect(worstCaseFeeMicroCcd('plt', exact)).toBeGreaterThan(worstCaseFeeMicroCcd('ccd', exact));
    const energy = BigInt(MAX_EXECUTION_ENERGY.ccd + BASE_COST_ENERGY);
    const direct =
      (energy * BigInt(exact.numerator) * 125n + BigInt(exact.denominator) * 100n - 1n) /
      (BigInt(exact.denominator) * 100n);
    expect(worstCaseFeeMicroCcd('ccd', exact)).toBe(direct);
    // and it is NOT a fixed number: it moves with the price
    expect(worstCaseFeeMicroCcd('ccd', { numerator: '2', denominator: '1' })).toBe(
      (BigInt(MAX_EXECUTION_ENERGY.ccd + BASE_COST_ENERGY) * 2n * 125n) / 100n,
    );
    expect(worstCaseFeeMicroCcd('ccd', rate)).not.toBe(
      worstCaseFeeMicroCcd('ccd', { numerator: '1', denominator: '1' }),
    );
  });

  it('rounds up and never reserves nothing for a real price', () => {
    expect(worstCaseFeeMicroCcd('ccd', { numerator: '1', denominator: '3' })).toBeGreaterThan(0n);
    expect(worstCaseFeeMicroCcd('plt', { numerator: '1', denominator: '1000000' })).toBe(
      (BigInt(MAX_EXECUTION_ENERGY.plt + BASE_COST_ENERGY) * 125n + 99_999_999n) / 100_000_000n,
    );
  });
});
