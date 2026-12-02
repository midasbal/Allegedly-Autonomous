// Test support. Random owner mandates and the pieces of one, shared by the property tests and the differential test.
import fc from 'fast-check';
import { buildMandate, type MandateInput } from '../../src/mandate.js';

export const OWNERS = [
  '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann',
  '3tYL6gbwkyr5D3DhLuJKgxXTFqnjf7NrbEFtw9o1r3qhjV8gZ8',
  '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR',
];
export const owner = fc.constantFrom(...OWNERS);

const hexDigits = fc.constantFrom(...'0123456789abcdefABCDEF'.split(''));
export const hexString = (min: number, max: number): fc.Arbitrary<string> =>
  fc.array(hexDigits, { minLength: min, maxLength: max }).map((a) => a.join(''));
export const address = hexString(40, 40).map((h) => `0x${h}`);

export const UINT256 = (1n << 256n) - 1n;
export const amount = fc.oneof(
  fc.bigInt({ min: 0n, max: 10n ** 7n }),
  fc.bigInt({ min: 0n, max: UINT256 }),
  fc.constantFrom(0n, 1n, UINT256, 1n << 53n, (1n << 53n) + 1n),
);
export const net = fc.integer({ min: 1, max: 2 ** 31 }).map((n) => `eip155:${n}`);
export const exp = fc.integer({ min: 1, max: 4_000_000_000 });

/** A well formed mandate input with at least one of asset, max, payees, that fits the registry's size limit. */
export const mandateInput: fc.Arbitrary<MandateInput> = fc
  .record({
    owner,
    net,
    exp,
    asset: fc.option(address, { nil: undefined }),
    max: fc.option(amount, { nil: undefined }),
    payees: fc.option(
      fc.uniqueArray(address, { minLength: 1, maxLength: 7, selector: (a) => a.toLowerCase() }),
      {
        nil: undefined,
      },
    ),
  })
  .filter((i) => i.asset !== undefined || i.max !== undefined || i.payees !== undefined)
  .map((i) => {
    const out: MandateInput = { owner: i.owner, net: i.net, exp: i.exp };
    if (i.asset !== undefined) out.asset = i.asset;
    if (i.max !== undefined) out.max = i.max;
    if (i.payees !== undefined) out.payees = i.payees;
    return out;
  })
  // a mandate that does not fit the registry's size limit is not one a user can store, so it is not generated
  .filter((i) => {
    try {
      buildMandate(i);
      return true;
    } catch {
      return false;
    }
  });

export const valid = mandateInput.map((i) => buildMandate(i));
export const hexOf = (text: string): string => Buffer.from(text, 'latin1').toString('hex');
