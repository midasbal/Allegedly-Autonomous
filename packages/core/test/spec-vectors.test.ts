import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '../src/bytes.js';
import { canonicalBytes, canonicalHash, canonicalJson } from '../src/canonical-json.js';
import { verifyRecorderSignature } from '../src/receipt.js';
import type { Receipt } from '../src/types.js';
import { SPEC_DIR, schemaErrors } from './support/schema.js';

interface Vectors {
  vectors: {
    name: string;
    body: Record<string, unknown>;
    canonicalJson: string;
    canonicalUtf8Hex: string;
    id: string;
  }[];
  recorderMessagePrefix: string;
  recorderVector: { vector: string; message: string; address: string; signature: `0x${string}` };
}
const doc = JSON.parse(readFileSync(resolve(SPEC_DIR, 'vectors/receipt-v1.vectors.json'), 'utf8')) as Vectors;

describe('receipt v1 spec vectors (synthetic, language-agnostic)', () => {
  it('has the expected vectors', () => {
    expect(doc.vectors.map((v) => v.name)).toEqual([
      'accept-with-chain-reads',
      'refuse-pin-mismatch-with-context-and-recorder',
      'refuse-precheck-before-any-chain-read',
      'string-escaping-and-property-order',
      'accept-settle-phase-reused',
      'refuse-rate-limited-before-any-chain-read',
    ]);
  });

  describe.each(doc.vectors)('$name', (vector) => {
    it('canonical text, canonical bytes and id are reproduced', () => {
      expect(canonicalJson(vector.body)).toBe(vector.canonicalJson);
      expect(bytesToHex(canonicalBytes(vector.body))).toBe(vector.canonicalUtf8Hex);
      expect(canonicalHash(vector.body)).toBe(vector.id);
    });

    it('is a valid receipt document under the JSON Schema', () => {
      expect(schemaErrors({ v: '1', id: vector.id, body: vector.body })).toEqual([]);
    });
  });

  it('the recorder signature in the vectors verifies against the address in the body', async () => {
    const vector = doc.vectors.find((v) => v.name === doc.recorderVector.vector)!;
    expect(doc.recorderVector.message).toBe(`${doc.recorderMessagePrefix}${vector.id}`);
    const receipt = {
      v: '1',
      id: vector.id,
      body: vector.body,
      recorderSignature: doc.recorderVector.signature,
    } as unknown as Receipt;
    expect((vector.body['recorder'] as { address: string }).address).toBe(doc.recorderVector.address);
    expect(await verifyRecorderSignature(receipt)).toMatchObject({ present: true, ok: true });
    expect(schemaErrors(receipt)).toEqual([]);
  });

  it('a recorder signature without a recorder in the body is rejected by the schema', () => {
    const vector = doc.vectors[0]!;
    expect(
      schemaErrors({ v: '1', id: vector.id, body: vector.body, recorderSignature: `0x${'11'.repeat(65)}` })
        .length,
    ).toBeGreaterThan(0);
  });
});

describe('the JSON Schema rejects malformed receipts', () => {
  const base = () => structuredClone(doc.vectors[0]!.body) as Record<string, any>;
  const wrap = (body: unknown) => ({ v: '1', id: 'a'.repeat(64), body });

  it('accepts the baseline', () => {
    expect(schemaErrors(wrap(base()))).toEqual([]);
  });

  it.each([
    ['an unknown property in the body', (b: Record<string, any>) => void (b['extra'] = 1)],
    [
      'a number where a decimal string is required',
      (b: Record<string, any>) => void (b['observedAtUnix'] = 1795356000),
    ],
    [
      'an accept verdict with a refusal reason',
      (b: Record<string, any>) => void (b['verdict'] = { decision: 'accept', reason: 'key_not_bound' }),
    ],
    [
      'a refusal with the accountable reason',
      (b: Record<string, any>) => void (b['verdict'] = { decision: 'refuse', reason: 'accountable' }),
    ],
    [
      'a precheck refusal without a detail',
      (b: Record<string, any>) => void (b['verdict'] = { decision: 'refuse', reason: 'precheck_failed' }),
    ],
    [
      'an unknown unsupported-signature detail',
      (b: Record<string, any>) =>
        void (b['verdict'] = { decision: 'refuse', reason: 'unsupported_signature', detail: 'smart_wallet' }),
    ],
    [
      'a detail on a reason that takes none',
      (b: Record<string, any>) =>
        void (b['verdict'] = { decision: 'refuse', reason: 'owner_mismatch', detail: 'x' }),
    ],
    [
      'an unknown reason',
      (b: Record<string, any>) => void (b['verdict'] = { decision: 'refuse', reason: 'because' }),
    ],
    ['a missing policy hash', (b: Record<string, any>) => void delete b['policyHash']],
    ['a read with an unknown id', (b: Record<string, any>) => void (b['reads'][0].id = 'somethingElse')],
    [
      'a chain block hash that is not 64 hex characters',
      (b: Record<string, any>) => void (b['chain'].block.hash = 'abc'),
    ],
    [
      'a binding namespace other than eip155',
      (b: Record<string, any>) => void (b['binding'].namespace = 'eip155:84532'),
    ],
    [
      'a notice that claims proof of payment',
      (b: Record<string, any>) => void (b['notice'] = 'Proof of payment.'),
    ],
  ])('rejects %s', (_label, mutate) => {
    const body = base();
    mutate(body);
    expect(schemaErrors(wrap(body)).length).toBeGreaterThan(0);
  });
});
