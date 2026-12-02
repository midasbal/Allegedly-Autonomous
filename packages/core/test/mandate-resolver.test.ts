import { describe, expect, it } from 'vitest';
import { buildMandate, type MandatePolicy } from '../src/mandate.js';
import { finalizeReceiptV2 } from '../src/receipt.js';
import { validateReceiptV2 } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import { resolveV2 } from '../src/resolver-v2.js';
import type { ReceiptBodyV2, ReceiptV2 } from '../src/types-v2.js';
import { loadNamespaceCase } from './support/fixtures.js';
import { asciiHex, countingReads, withMandate } from './support/mandate-reader.js';
import { RecordedChainReader } from './support/recorded-reader.js';
import { schemaErrorsV2 } from './support/schema.js';

// RECORDED from the live testnet: the demo payer key is accountable under eip155:84532, owner 4AT18..., token 6b06...
// The registry reads are those recordings. The getMetadata answers are constructed (see support/mandate-reader.ts), so
// that every status of a mandate can be tested; the live mandate runs are recorded separately.
const c = loadNamespaceCase('payer-migrated-now');
const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const OTHER = '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann';
const USDC = c.requirements.asset;
const SELLER = c.requirements.payTo;
const STRANGER = '0x2222222222222222222222222222222222222222';
const SLOT = Math.floor(Date.parse((c.body as ReceiptBodyV2).chain!.block.slotTime) / 1000);

const mandate = (over: Partial<Parameters<typeof buildMandate>[0]> = {}): string =>
  asciiHex(
    buildMandate({
      owner: OWNER,
      net: 'eip155:84532',
      asset: USDC,
      max: 2000,
      payees: [SELLER],
      exp: SLOT + 3600,
      ...over,
    }),
  );

const resolve = (
  valueHex: string | null,
  mandatePolicy: MandatePolicy | undefined,
  extra: { nowUnix?: number; pin?: object } = {},
) =>
  resolveV2({
    paymentPayload: c.paymentPayload,
    requirements: c.requirements,
    policy: {
      ...c.policy,
      ...(mandatePolicy !== undefined ? { mandate: mandatePolicy } : {}),
      ...(extra.pin ? { pin: extra.pin } : {}),
    },
    reader: withMandate(new RecordedChainReader(c.calls), valueHex),
    nowUnix: extra.nowUnix ?? c.nowUnix,
  });
const seal = (body: ReceiptBodyV2): Promise<ReceiptV2> => finalizeReceiptV2(body, {});
const offline = (valueHex: string | null) => ({
  reader: withMandate(new RecordedChainReader(c.calls), valueHex),
  recorderAccountability: false,
});
const failed = (report: { checks: { name: string; result: string }[] }): string[] =>
  report.checks.filter((x) => x.result === 'fail').map((x) => x.name);
const refusal = (field: string) => ({ decision: 'refuse', reason: 'mandate_violation', detail: { field } });

describe('policy.mandate "off" (the default)', () => {
  it('reads no metadata and records no mandate, whatever is stored', async () => {
    const { reader, invoked } = countingReads(
      withMandate(new RecordedChainReader(c.calls), mandate({ max: 1 })),
    );
    const { verdict, body } = await resolveV2({
      paymentPayload: c.paymentPayload,
      requirements: c.requirements,
      policy: c.policy,
      reader,
      nowUnix: c.nowUnix,
    });
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(invoked).not.toContain('getMetadata');
    expect(body.reads.map((r) => r.id)).not.toContain('getMetadata');
    expect(body.decoded?.mandate).toBeUndefined();
    expect(body.policy.mandate).toBe('off');
  });

  it('is what a policy without the field means, and "off" written out gives the same verdict', async () => {
    expect((await resolve(mandate({ max: 1 }), undefined)).verdict.decision).toBe('accept');
    expect((await resolve(mandate({ max: 1 }), 'off')).verdict.decision).toBe('accept');
  });
});

describe('policy.mandate "enforce"', () => {
  it('absent: accepted, and the read and the status are recorded', async () => {
    const { verdict, body } = await resolve(null, 'enforce');
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    const read = body.reads.find((r) => r.id === 'getMetadata');
    expect(read).toBeDefined();
    expect(read?.contractName).toBe('CIS-8004');
    expect(body.decoded?.mandate).toEqual({ status: 'absent', valueHex: null, ownerMatches: null });
    expect(body.policy.mandate).toBe('enforce');
  });

  it('an empty entry is absent too: a cleared mandate', async () => {
    const { verdict, body } = await resolve('', 'enforce');
    expect(verdict.decision).toBe('accept');
    expect(body.decoded?.mandate).toEqual({ status: 'absent', valueHex: '', ownerMatches: null });
  });

  it('stale: another owner than the agent has now, recorded and accepted, and never enforced', async () => {
    const stale = mandate({ owner: OTHER, max: 1 });
    const { verdict, body } = await resolve(stale, 'enforce');
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.decoded?.mandate).toMatchObject({ status: 'stale', ownerMatches: false });
    expect(body.decoded?.mandate?.parsed).toBeUndefined();
  });

  it('malformed refuses mandate_violation, field malformed', async () => {
    const { verdict, body } = await resolve(asciiHex('limits: ten dollars'), 'enforce');
    expect(verdict).toEqual(refusal('malformed'));
    expect(body.decoded?.mandate?.status).toBe('malformed');
    // the agent itself was found: the refusal names it, as a pin_mismatch does
    expect(body.binding.matched).toBe('eip155:84532');
  });

  it('expired refuses mandate_violation, field expired, and the boundary is the slot time of the pinned block', async () => {
    expect((await resolve(mandate({ exp: SLOT }), 'enforce')).verdict).toEqual(refusal('expired'));
    expect((await resolve(mandate({ exp: SLOT - 3600 }), 'enforce')).verdict).toEqual(refusal('expired'));
    expect((await resolve(mandate({ exp: SLOT + 1 }), 'enforce')).verdict.decision).toBe('accept');
  });

  it('expiry depends only on the pinned block: a local clock past exp, or before it, changes nothing', async () => {
    const value = mandate({ exp: SLOT + 1 });
    // c.nowUnix is later than SLOT + 1, so the local clock says the mandate has expired; the block says it has not
    expect(c.nowUnix).toBeGreaterThan(SLOT + 1);
    const a = await resolve(value, 'enforce');
    expect(a.verdict.decision).toBe('accept');
    expect(a.body.decoded?.mandate?.status).toBe('valid');
    // moving the clock inside the payment's validity window does not move the answer either
    for (const delta of [-60, -1, 0, 30, 80]) {
      const b = await resolve(value, 'enforce', { nowUnix: c.nowUnix + delta });
      expect(b.body.decoded?.mandate).toEqual(a.body.decoded?.mandate);
      expect(b.verdict).toEqual(a.verdict);
    }
    // and the real clock is never read
    const realNow = Date.now;
    try {
      Date.now = () => 9_000_000_000_000;
      expect((await resolve(value, 'enforce')).body.decoded?.mandate?.status).toBe('valid');
      Date.now = () => 1_000;
      expect((await resolve(mandate({ exp: SLOT }), 'enforce')).body.decoded?.mandate?.status).toBe(
        'expired',
      );
    } finally {
      Date.now = realNow;
    }
  });

  it('valid: a payment inside every limit is accepted, and the parsed mandate is recorded', async () => {
    const { verdict, body } = await resolve(mandate(), 'enforce');
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.decoded?.mandate).toMatchObject({
      status: 'valid',
      ownerMatches: true,
      parsed: { owner: OWNER, net: 'eip155:84532', max: '2000', payees: [SELLER.toLowerCase()] },
    });
  });

  it.each([
    ['max', mandate({ max: 999 })],
    ['payee', mandate({ payees: [STRANGER] })],
    ['asset', mandate({ asset: STRANGER })],
    ['network', mandate({ net: 'eip155:8453' })],
  ])('valid, but the payment breaks %s: refused mandate_violation naming it', async (field, value) => {
    const { verdict, body } = await resolve(value, 'enforce');
    expect(verdict).toEqual(refusal(field));
    expect(body.decoded?.mandate?.status).toBe('valid');
  });

  it('the amount is compared exactly: a payment of exactly max is accepted, one unit more is refused', async () => {
    expect((await resolve(mandate({ max: 1000 }), 'enforce')).verdict.decision).toBe('accept');
    expect((await resolve(mandate({ max: 999 }), 'enforce')).verdict).toEqual(refusal('max'));
  });

  it('is read only after everything else accepted: a pin that refuses means no mandate is read', async () => {
    const { reader, invoked } = countingReads(withMandate(new RecordedChainReader(c.calls), mandate()));
    const { verdict, body } = await resolveV2({
      paymentPayload: c.paymentPayload,
      requirements: c.requirements,
      policy: { ...c.policy, mandate: 'enforce', pin: { expectedOwner: OTHER } },
      reader,
      nowUnix: c.nowUnix,
    });
    expect(verdict).toMatchObject({ reason: 'pin_mismatch' });
    expect(invoked).not.toContain('getMetadata');
    expect(body.decoded?.mandate).toBeUndefined();
  });
});

describe('policy.mandate "require"', () => {
  it('refuses an agent with no mandate, or one that names another owner, with mandate_required', async () => {
    expect((await resolve(null, 'require')).verdict).toEqual({
      decision: 'refuse',
      reason: 'mandate_required',
    });
    expect((await resolve('', 'require')).verdict).toEqual({
      decision: 'refuse',
      reason: 'mandate_required',
    });
    expect((await resolve(mandate({ owner: OTHER }), 'require')).verdict).toEqual({
      decision: 'refuse',
      reason: 'mandate_required',
    });
  });

  it('otherwise behaves as "enforce"', async () => {
    expect((await resolve(mandate(), 'require')).verdict.decision).toBe('accept');
    expect((await resolve(mandate({ max: 1 }), 'require')).verdict).toEqual(refusal('max'));
    expect((await resolve(mandate({ exp: SLOT }), 'require')).verdict).toEqual(refusal('expired'));
    expect((await resolve(asciiHex('x'), 'require')).verdict).toEqual(refusal('malformed'));
  });
});

describe('the receipts and their replay', () => {
  const cases: [string, string | null, MandatePolicy][] = [
    ['absent', null, 'enforce'],
    ['stale', mandate({ owner: OTHER }), 'enforce'],
    ['valid and inside', mandate(), 'enforce'],
    ['valid and over max', mandate({ max: 5 }), 'enforce'],
    ['valid and wrong payee', mandate({ payees: [STRANGER] }), 'require'],
    ['expired', mandate({ exp: SLOT }), 'enforce'],
    ['malformed', asciiHex('v=1;oops'), 'enforce'],
    ['absent under require', null, 'require'],
  ];

  it.each(cases)(
    '%s: the receipt validates against the validator and the schema, and replays with every check passing',
    async (_name, value, policy) => {
      const { body } = await resolve(value, policy);
      const receipt = await seal(body);
      expect(validateReceiptV2(receipt)).toEqual([]);
      expect(schemaErrorsV2(receipt)).toEqual([]);
      const report = await replay(receipt, offline(value));
      expect(failed(report)).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.checks.find((x) => x.name === 'read.getMetadata.parameter')?.result).toBe('pass');
      expect(report.checks.find((x) => x.name === 'verdict.reevaluated')?.detail).toContain('the mandate is');
    },
  );

  it('replay re-evaluates the mandate from the recorded read: a changed verdict, status or read is found', async () => {
    const value = mandate({ max: 5 });
    const { body } = await resolve(value, 'enforce');
    const mutate = (change: (b: ReceiptBodyV2) => void): ReceiptBodyV2 => {
      const copy = structuredClone(body);
      change(copy);
      return copy;
    };
    // the gate said refuse; a receipt that says accept does not follow from the recorded bytes
    const accepted = mutate((b) => void (b.verdict = { decision: 'accept', reason: 'accountable' }));
    expect(failed(await replay(await seal(accepted), offline(value)))).toContain('verdict.reevaluated');
    // a different field named
    const otherField = mutate((b) => void (b.verdict = refusal('payee') as ReceiptBodyV2['verdict']));
    expect(failed(await replay(await seal(otherField), offline(value)))).toContain('verdict.reevaluated');
    // a parsed mandate that is not what the bytes say (well formed, so it reaches the replay)
    const wrongParsed = mutate((b) => void (b.decoded!.mandate!.parsed!.max = '6'));
    expect(failed(await replay(await seal(wrongParsed), offline(value)))).toContain('verdict.reevaluated');
    // the mandate read taken out: the policy says a mandate was in force, so the receipt must hold the read
    const noRead = mutate((b) => void (b.reads = b.reads.filter((r) => r.id !== 'getMetadata')));
    expect(failed(await replay(await seal(noRead), offline(value)))).toContain('verdict.reevaluated');
    // the chain now holds another value than the receipt recorded: the return bytes differ
    expect(failed(await replay(await seal(body), offline(mandate({ max: 6 }))))).toContain(
      'read.getMetadata.return',
    );
  });

  it('a receipt made when policy.mandate was off replays without any metadata read', async () => {
    const { body } = await resolve(mandate(), 'off');
    const report = await replay(await seal(body), {
      reader: new RecordedChainReader(c.calls),
      recorderAccountability: false,
    });
    expect(failed(report)).toEqual([]);
  });

  it('the validator and the schema reject a mandate record that does not fit its status', async () => {
    const { body } = await resolve(mandate(), 'enforce');
    // [the change, whether the JSON Schema can see it too]. A rule across fields, such as which ownerMatches goes with
    // which status, is checked by the validator only.
    const variants: [(b: Record<string, any>) => void, boolean][] = [
      [(b) => void delete b['decoded'].mandate.parsed, true],
      [(b) => void (b['decoded'].mandate.status = 'absent'), true],
      [(b) => void (b['decoded'].mandate.ownerMatches = false), false],
      [(b) => void (b['decoded'].mandate.status = 'unknown'), true],
      [(b) => void (b['decoded'].mandate.parsed.payees = []), true],
      [(b) => void (b['decoded'].mandate.parsed.max = '01'), true],
      [(b) => void (b['decoded'].mandate.valueHex = 'zz'), true],
      [(b) => void (b['decoded'].mandate.extra = 1), true],
      [(b) => void (b['policy'].mandate = 'always'), true],
    ];
    for (const [change, schemaSeesIt] of variants) {
      const copy = structuredClone(body) as unknown as Record<string, any>;
      change(copy);
      const receipt = { v: '2', id: 'a'.repeat(64), body: copy } as unknown as ReceiptV2;
      expect(validateReceiptV2(receipt).length).toBeGreaterThan(0);
      if (schemaSeesIt) expect(schemaErrorsV2(receipt).length).toBeGreaterThan(0);
    }
  });
});
