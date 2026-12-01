import canonicalize from 'canonicalize';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8 } from './bytes.js';

/**
 * RFC 8785 (JSON Canonicalization Scheme) serialization.
 *
 * The implementation is the `canonicalize` package (Apache-2.0, no dependencies, plain JavaScript,
 * runs unchanged in Node and browsers). It is validated against the vectors published in the RFC by
 * test/rfc8785.test.ts. This wrapper adds an I-JSON guard so that values that RFC 8785 cannot
 * represent (non-finite numbers, undefined, bigint) fail loudly instead of being silently altered.
 */
export function canonicalJson(value: unknown): string {
  assertIJson(value, '$');
  const text = canonicalize(value);
  if (typeof text !== 'string') throw new Error('value could not be canonicalized');
  return text;
}

export function canonicalBytes(value: unknown): Uint8Array {
  return utf8(canonicalJson(value));
}

export function sha256Hex(input: Uint8Array | string): string {
  return bytesToHex(sha256(typeof input === 'string' ? utf8(input) : input));
}

/** sha256 of the RFC 8785 canonical form, as 64 lowercase hex characters. */
export function canonicalHash(value: unknown): string {
  return sha256Hex(canonicalBytes(value));
}

function assertIJson(value: unknown, path: string): void {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return;
    case 'number':
      if (!Number.isFinite(value)) throw new Error(`non-finite number at ${path}`);
      return;
    case 'object': {
      if (value === null) return;
      if (Array.isArray(value)) {
        value.forEach((v, i) => assertIJson(v, `${path}[${i}]`));
        return;
      }
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) assertIJson(v, `${path}.${k}`);
      return;
    }
    default:
      throw new Error(`value of type ${typeof value} at ${path} is not allowed in canonical JSON`);
  }
}
