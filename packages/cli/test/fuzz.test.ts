import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { announce, fuzz } from '../../core/test/support/fuzz.js';
import { decodePaymentText } from '../src/commands/resolve.js';
import { UsageError } from '../src/command.js';

announce('cli fuzz');

/** What decodePaymentText did with a text: returned a value, or threw the CLI's own usage error. Anything else is a bug. */
function outcome(text: string): { value: unknown } | 'usage-error' | Error {
  try {
    return { value: decodePaymentText(text) };
  } catch (error) {
    return error instanceof UsageError ? 'usage-error' : (error as Error);
  }
}

describe('decodePaymentText, the payment header and file decoding', () => {
  it('on any text: returns a value or throws a UsageError, never anything else', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.string({ unit: 'binary', maxLength: 40 }),
          fc.base64String(),
          fc.constantFrom('', ' ', 'null', '{}', '[]', '%%%', '=', '===='),
        ),
        (text) => {
          const result = outcome(text);
          expect(result === 'usage-error' || (typeof result === 'object' && 'value' in result)).toBe(true);
        },
      ),
      fuzz(800),
    );
  });

  it('reads the JSON form and the base64 form of any JSON value to the same value', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const json = JSON.stringify(value);
        expect(decodePaymentText(json)).toEqual(JSON.parse(json));
        expect(decodePaymentText(Buffer.from(json).toString('base64'))).toEqual(JSON.parse(json));
        expect(decodePaymentText(`  ${json}\n`)).toEqual(JSON.parse(json));
      }),
      fuzz(400),
    );
  });

  it('refuses a text that is neither, with the same error every time', () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => outcome(s) === 'usage-error'),
        (text) => {
          expect(() => decodePaymentText(text)).toThrow('neither JSON nor a base64 encoded JSON payload');
        },
      ),
      fuzz(200),
    );
  });
});
