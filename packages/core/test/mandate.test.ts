import { describe, expect, it } from 'vitest';
import {
  MANDATE_KEY,
  MANDATE_MAX_VALUE_BYTES,
  applyMandate,
  assessMandate,
  buildMandate,
  mandateBreaks,
  parseMandate,
  type MandatePayment,
} from '../src/mandate.js';
import type { DecodedV2, VerdictV2 } from '../src/types-v2.js';

const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const OTHER = '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const SELLER = '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f';
const STRANGER = '0x1111111111111111111111111111111111111111';
const hexOfText = (text: string): string => Buffer.from(text, 'latin1').toString('hex');
const SLOT = 1_796_250_000;

const full = buildMandate({
  owner: OWNER,
  net: 'eip155:84532',
  asset: USDC,
  max: 2000,
  payees: [SELLER],
  exp: SLOT + 3600,
});
const payment: MandatePayment = { network: 'eip155:84532', asset: USDC, payTo: SELLER, value: '1000' };

describe('the mandate grammar', () => {
  it('builds the one canonical order, and parses it back with lowercase addresses', () => {
    expect(full).toBe(
      `v=1;owner=${OWNER};net=eip155:84532;asset=${USDC};max=2000;payees=${SELLER};exp=${SLOT + 3600}`,
    );
    const parsed = parseMandate(full);
    expect(parsed).toEqual({
      ok: true,
      mandate: {
        owner: OWNER,
        net: 'eip155:84532',
        asset: USDC.toLowerCase(),
        max: '2000',
        payees: [SELLER.toLowerCase()],
        exp: String(SLOT + 3600),
      },
    });
  });

  it('accepts the fields in any order, and any one of asset, max and payees on its own', () => {
    const base = `owner=${OWNER};net=eip155:1;exp=1796999999;v=1`;
    expect(parseMandate(`${base};max=5`).ok).toBe(true);
    expect(parseMandate(`${base};asset=${USDC}`).ok).toBe(true);
    expect(parseMandate(`${base};payees=${SELLER}|${STRANGER}`).ok).toBe(true);
    expect(parseMandate(`exp=1796999999;payees=${SELLER};net=eip155:1;owner=${OWNER};v=1`).ok).toBe(true);
  });

  it('compares addresses case-insensitively', () => {
    const upper = buildMandate({
      owner: OWNER,
      net: 'eip155:84532',
      payees: [SELLER.toUpperCase().replace('0X', '0x')],
      exp: 1 + SLOT,
    });
    const parsed = parseMandate(upper);
    if (!parsed.ok) throw new Error(parsed.why);
    expect(parsed.mandate.payees).toEqual([SELLER.toLowerCase()]);
    expect(mandateBreaks(parsed.mandate, { ...payment, payTo: SELLER.toLowerCase() })).toBeNull();
    expect(
      mandateBreaks(parsed.mandate, { ...payment, payTo: SELLER.toUpperCase().replace('0X', '0x') }),
    ).toBeNull();
  });

  const BASE = `v=1;owner=${OWNER};net=eip155:84532;max=1;exp=1796999999`;
  it.each([
    ['an empty value', ''],
    ['no fields at all', ';'],
    ['a missing v', `owner=${OWNER};net=eip155:84532;max=1;exp=1796999999`],
    ['a version that is not 1', BASE.replace('v=1', 'v=2')],
    ['a missing owner', `v=1;net=eip155:84532;max=1;exp=1796999999`],
    ['a missing net', `v=1;owner=${OWNER};max=1;exp=1796999999`],
    ['a missing exp', `v=1;owner=${OWNER};net=eip155:84532;max=1`],
    ['none of asset, max and payees', `v=1;owner=${OWNER};net=eip155:84532;exp=1796999999`],
    ['a duplicate field', `${BASE};max=2`],
    ['a duplicate v', `${BASE};v=1`],
    ['an unknown field', `${BASE};memo=x`],
    ['an empty field value', `${BASE};asset=`],
    ['a field with no value sign', `${BASE};asset`],
    ['two equals signs', `${BASE};asset==${USDC}`],
    ['an empty segment', `${BASE};;`],
    ['a leading separator', `;${BASE}`],
    ['a trailing separator', `${BASE};`],
    ['a space', `${BASE} `],
    ['a space inside', BASE.replace('net=', 'net= ')],
    ['a quote', `${BASE}"`],
    ['an ampersand', `${BASE};a&b=1`],
    ['a non-ASCII character', BASE.replace('max=1', 'max=1é')],
    ['a control character', `${BASE}\n`],
    ['an owner that is not an account', BASE.replace(OWNER, 'notanaccount')],
    ['an owner with a character outside base58', BASE.replace(OWNER, `0${OWNER.slice(1)}`)],
    ['a net that is not eip155', BASE.replace('eip155:84532', 'solana:1')],
    ['a net with a leading zero', BASE.replace('eip155:84532', 'eip155:084532')],
    ['a net with no chain id', BASE.replace('eip155:84532', 'eip155')],
    ['an asset that is not an address', `${BASE};asset=0x1234`],
    ['an asset without 0x', `${BASE};asset=${USDC.slice(2)}`],
    ['a max with a leading zero', BASE.replace('max=1', 'max=01')],
    ['a negative max', BASE.replace('max=1', 'max=-1')],
    ['a decimal max', BASE.replace('max=1', 'max=1.5')],
    ['a max above 2^256 - 1', BASE.replace('max=1', `max=${(1n << 256n).toString()}`)],
    ['an exp of zero', BASE.replace('exp=1796999999', 'exp=0')],
    ['an exp with a sign', BASE.replace('exp=1796999999', 'exp=+5')],
    ['an exp of 13 digits', BASE.replace('exp=1796999999', 'exp=1000000000000')],
    ['an empty payee list', `${BASE};payees=`],
    ['a payee that is not an address', `${BASE};payees=${SELLER}|0xabc`],
    ['an empty payee between separators', `${BASE};payees=${SELLER}||${STRANGER}`],
    ['a payee given twice', `${BASE};payees=${SELLER}|${SELLER.toLowerCase()}`],
    [
      'more than 16 payees',
      `${BASE};payees=${Array.from({ length: 17 }, (_v, i) => `0x${i.toString(16).padStart(40, '0')}`).join('|')}`,
    ],
    [
      'a value over the size limit',
      `${BASE};payees=${Array.from({ length: 9 }, (_v, i) => `0x${i.toString(16).padStart(40, '0')}`).join('|')}`,
    ],
  ])('is malformed with %s', (_name, text) => {
    expect(parseMandate(text).ok).toBe(false);
  });

  it('keeps to the registry limit: 476 bytes of value next to the 10-byte key, and a build that is too long throws', () => {
    expect(MANDATE_KEY).toBe('aa/mandate');
    expect(MANDATE_MAX_VALUE_BYTES).toBe(476);
    const payees = (n: number) =>
      Array.from({ length: n }, (_v, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`);
    // the measured limits on testnet: 7 payees with asset and max, 8 with only payees
    expect(
      buildMandate({
        owner: OWNER,
        net: 'eip155:84532',
        asset: USDC,
        max: 2000,
        payees: payees(7),
        exp: 1796999999,
      }).length,
    ).toBe(458);
    expect(() =>
      buildMandate({
        owner: OWNER,
        net: 'eip155:84532',
        asset: USDC,
        max: 2000,
        payees: payees(8),
        exp: 1796999999,
      }),
    ).toThrow('longer than 476');
    expect(
      buildMandate({ owner: OWNER, net: 'eip155:84532', payees: payees(8), exp: 1796999999 }).length,
    ).toBe(443);
    expect(() =>
      buildMandate({ owner: OWNER, net: 'eip155:84532', payees: payees(9), exp: 1796999999 }),
    ).toThrow('longer than 476');
  });

  it('never throws, on any string', () => {
    for (const text of ['\u0000', '\ud800', '=', ';;;', '=;=', 'v=1;v=1', '\u{1F600}', 'a'.repeat(5000)]) {
      expect(() => parseMandate(text)).not.toThrow();
      expect(parseMandate(text).ok).toBe(false);
    }
  });
});

describe('the status of a stored mandate', () => {
  const assess = (valueHex: string | null, over: { agentOwner?: string; slotUnix?: number } = {}) =>
    assessMandate({ valueHex, agentOwner: over.agentOwner ?? OWNER, slotUnix: over.slotUnix ?? SLOT });

  it('absent: no entry, or an empty one (an empty value is how an entry is cleared)', () => {
    expect(assess(null)).toEqual({ status: 'absent', valueHex: null, ownerMatches: null });
    expect(assess('')).toEqual({ status: 'absent', valueHex: '', ownerMatches: null });
  });

  it('malformed: bytes that are not a mandate, including bytes outside printable ASCII', () => {
    expect(assess(hexOfText('hello')).status).toBe('malformed');
    expect(assess('ff00').status).toBe('malformed');
    expect(assess(hexOfText(`${full}\n`)).status).toBe('malformed');
    expect(assess('abc').status).toBe('malformed');
  });

  it('valid: names the owner, and has not expired at the pinned block', () => {
    const decoded = assess(hexOfText(full));
    expect(decoded.status).toBe('valid');
    expect(decoded.ownerMatches).toBe(true);
    expect(decoded.parsed?.max).toBe('2000');
  });

  it('stale: it names another owner than the agent has now, and is not enforced however else it reads', () => {
    expect(assess(hexOfText(full), { agentOwner: OTHER })).toMatchObject({
      status: 'stale',
      ownerMatches: false,
    });
    // a stale mandate that has also expired is stale, not expired: it is about someone else
    expect(assess(hexOfText(full), { agentOwner: OTHER, slotUnix: SLOT + 10 ** 6 }).status).toBe('stale');
  });

  it('expired: exp at or before the slot time of the pinned block, and the boundary is inclusive', () => {
    const at = (exp: number) => hexOfText(buildMandate({ owner: OWNER, net: 'eip155:84532', max: 1, exp }));
    expect(assess(at(SLOT + 1)).status).toBe('valid');
    expect(assess(at(SLOT)).status).toBe('expired');
    expect(assess(at(SLOT - 1)).status).toBe('expired');
  });

  it('depends on nothing but its inputs: the same bytes at the same block give the same status, whatever the local clock says', () => {
    const value = hexOfText(full);
    const before = assess(value);
    const realNow = Date.now;
    try {
      // a local clock a century ahead changes nothing: the function has no clock input
      Date.now = () => 4_000_000_000_000;
      expect(assess(value)).toEqual(before);
      Date.now = () => 0;
      expect(assess(value)).toEqual(before);
    } finally {
      Date.now = realNow;
    }
  });
});

describe('what a payment may do under a valid mandate', () => {
  const parsed = (text: string) => {
    const p = parseMandate(text);
    if (!p.ok) throw new Error(p.why);
    return p.mandate;
  };
  const m = parsed(full);

  it('passes a payment inside every limit', () => {
    expect(mandateBreaks(m, payment)).toBeNull();
    expect(mandateBreaks(m, { ...payment, value: '2000' })).toBeNull(); // max is inclusive
    expect(mandateBreaks(m, { ...payment, value: '0' })).toBeNull();
  });

  it('names the field a payment breaks, in the order network, asset, max, payee', () => {
    expect(mandateBreaks(m, { ...payment, network: 'eip155:1' })).toBe('network');
    expect(mandateBreaks(m, { ...payment, asset: STRANGER })).toBe('asset');
    expect(mandateBreaks(m, { ...payment, value: '2001' })).toBe('max');
    expect(mandateBreaks(m, { ...payment, payTo: STRANGER })).toBe('payee');
    // when several break, the first in that order is named
    expect(mandateBreaks(m, { network: 'eip155:1', asset: STRANGER, payTo: STRANGER, value: '99999' })).toBe(
      'network',
    );
    expect(mandateBreaks(m, { ...payment, asset: STRANGER, value: '99999' })).toBe('asset');
    expect(mandateBreaks(m, { ...payment, value: '99999', payTo: STRANGER })).toBe('max');
  });

  it('checks only the fields the mandate has', () => {
    const onlyMax = parsed(`v=1;owner=${OWNER};net=eip155:84532;max=5;exp=1796999999`);
    expect(mandateBreaks(onlyMax, { ...payment, asset: STRANGER, payTo: STRANGER, value: '5' })).toBeNull();
    const onlyPayees = parsed(`v=1;owner=${OWNER};net=eip155:84532;payees=${SELLER};exp=1796999999`);
    expect(mandateBreaks(onlyPayees, { ...payment, value: '10000000000' })).toBeNull();
    expect(mandateBreaks(onlyPayees, { ...payment, payTo: STRANGER })).toBe('payee');
  });

  it('handles amounts beyond 2^53 exactly', () => {
    const big = parsed(`v=1;owner=${OWNER};net=eip155:84532;max=9007199254740993;exp=1796999999`);
    expect(mandateBreaks(big, { ...payment, value: '9007199254740993' })).toBeNull();
    expect(mandateBreaks(big, { ...payment, value: '9007199254740994' })).toBe('max');
  });
});

describe('applying a mandate to an accepted decision', () => {
  const accepted: VerdictV2 = { decision: 'accept', reason: 'accountable' };
  const decoded = { matches: [], selected: null } as unknown as DecodedV2;
  const apply = (
    policy: 'enforce' | 'require',
    valueHex: string | null,
    over: { payment?: Partial<MandatePayment>; agentOwner?: string; slotUnix?: number } = {},
  ) =>
    applyMandate({
      verdict: accepted,
      decoded,
      policy,
      valueHex,
      slotUnix: over.slotUnix ?? SLOT,
      agentOwner: over.agentOwner ?? OWNER,
      payment: { ...payment, ...over.payment },
    });
  const value = hexOfText(full);

  it.each([
    ['absent', null, 'accept', 'refuse mandate_required'],
    ['absent (empty)', '', 'accept', 'refuse mandate_required'],
  ] as const)(
    '%s: "enforce" accepts and records, "require" refuses mandate_required',
    (_n, hex, enforce, require) => {
      expect(apply('enforce', hex).verdict).toEqual(accepted);
      expect(apply('enforce', hex).decoded.mandate?.status).toBe('absent');
      expect(apply('require', hex).verdict).toEqual({ decision: 'refuse', reason: 'mandate_required' });
      expect(enforce).toBe('accept');
      expect(require).toBe('refuse mandate_required');
    },
  );

  it('stale: "enforce" accepts and records it, "require" refuses mandate_required', () => {
    expect(apply('enforce', value, { agentOwner: OTHER }).verdict).toEqual(accepted);
    expect(apply('enforce', value, { agentOwner: OTHER }).decoded.mandate?.status).toBe('stale');
    expect(apply('require', value, { agentOwner: OTHER }).verdict).toEqual({
      decision: 'refuse',
      reason: 'mandate_required',
    });
    // a stale mandate is not enforced: a payment that would break it is accepted under "enforce"
    expect(apply('enforce', value, { agentOwner: OTHER, payment: { value: '999999' } }).verdict).toEqual(
      accepted,
    );
  });

  it.each(['enforce', 'require'] as const)(
    '%s: malformed refuses mandate_violation malformed, expired refuses expired',
    (policy) => {
      expect(apply(policy, hexOfText('junk')).verdict).toEqual({
        decision: 'refuse',
        reason: 'mandate_violation',
        detail: { field: 'malformed' },
      });
      expect(apply(policy, value, { slotUnix: SLOT + 7200 }).verdict).toEqual({
        decision: 'refuse',
        reason: 'mandate_violation',
        detail: { field: 'expired' },
      });
    },
  );

  it.each(['enforce', 'require'] as const)(
    '%s: a valid mandate accepts a payment inside it and names the field of one outside it',
    (policy) => {
      expect(apply(policy, value).verdict).toEqual(accepted);
      expect(apply(policy, value).decoded.mandate?.status).toBe('valid');
      for (const [over, field] of [
        [{ value: '2001' }, 'max'],
        [{ payTo: STRANGER }, 'payee'],
        [{ asset: STRANGER }, 'asset'],
        [{ network: 'eip155:8453' }, 'network'],
      ] as const)
        expect(apply(policy, value, { payment: over }).verdict).toEqual({
          decision: 'refuse',
          reason: 'mandate_violation',
          detail: { field },
        });
    },
  );

  it('records valueHex, the parsed mandate only when valid, and whether the owner matches', () => {
    expect(apply('enforce', value).decoded.mandate).toMatchObject({
      status: 'valid',
      valueHex: value,
      ownerMatches: true,
    });
    expect(apply('enforce', hexOfText('junk')).decoded.mandate).toEqual({
      status: 'malformed',
      valueHex: hexOfText('junk'),
      ownerMatches: null,
    });
    expect(apply('enforce', value, { slotUnix: SLOT + 7200 }).decoded.mandate?.parsed).toBeUndefined();
  });
});
