import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_OWNER_EXPIRY_SECONDS,
  OWNER_CALLS,
  OWNER_METADATA_KEYS,
  checkOwnerTransaction,
  metadataKeyOf,
  parseOwnerTransaction,
  type OwnerTransactionRecord,
} from '../../src/owner-tx.js';
import { TESTNET_REGISTRY } from '../../src/registry.js';
import { throwawayAccount } from '../support/ccd-tx.js';
import { setMetadataParameter } from '../support/owner-tx.js';
import { announce, fuzz } from '../support/fuzz.js';

announce('owner-tx.fuzz');

// Properties of the owner sponsor's policy: whatever a client sends, the sponsor co-signs exactly the four allowed calls on the
// registry each belongs to, with no CCD, a bounded energy and expiry, and only the mandate or attestation key; and the reader of
// a transaction and of a parameter never throws.
const NOW = 2_000_000_000;
const sponsor = throwawayAccount().address;
const sender = throwawayAccount().address;
const context = { sponsor, registry: TESTNET_REGISTRY, nowUnix: NOW };
const NAMES = [
  ...Object.keys(OWNER_CALLS),
  'CIS-8004.revoke',
  'CIS-8.revoke',
  'CIS-2.transfer',
  'CIS-8004.transfer',
];
const KEYS = [...OWNER_METADATA_KEYS, 'aa/card', 'aa/other', 'x', 'aa/mandatee'];
const CONTRACTS = [
  TESTNET_REGISTRY.keyRegistry,
  TESTNET_REGISTRY.agentRegistry,
  { index: '1', subindex: '0' },
  { index: TESTNET_REGISTRY.keyRegistry.index, subindex: '1' },
];

const base = (over: Partial<OwnerTransactionRecord>): OwnerTransactionRecord => ({
  sender,
  nonce: '1',
  expiry: String(NOW + 100),
  energy: '1000',
  numSignatures: '1',
  sponsor,
  sponsorNumSignatures: '1',
  amount: '0',
  contract: TESTNET_REGISTRY.keyRegistry,
  receiveName: 'CIS-8.registerExternalKey',
  parameterHex: '00',
  senderSignatures: [{ credential: '0', key: '0', signature: 'ab'.repeat(64) }],
  ...over,
});

describe('the owner sponsor policy, over every combination of what a client may write', () => {
  it('co-signs exactly when the call, its registry, the amount, the energy, the expiry, the sponsor and the metadata key are all allowed', () => {
    fc.assert(
      fc.property(
        fc.record({
          name: fc.constantFrom(...NAMES),
          contract: fc.constantFrom(...CONTRACTS),
          amount: fc.constantFrom('0', '0', '0', '1', '1000000'),
          energy: fc.integer({ min: 0, max: 20_000 }),
          expiryDelta: fc.integer({ min: -100, max: 1000 }),
          sponsorIsUs: fc.boolean(),
          senderIsSponsor: fc.boolean(),
          key: fc.constantFrom(...KEYS),
          junkParameter: fc.boolean(),
        }),
        (c) => {
          const parameterHex = c.junkParameter
            ? '0102'
            : setMetadataParameter('9806000000000000', c.key, new Uint8Array(3));
          const tx = base({
            receiveName: c.name,
            contract: c.contract,
            amount: c.amount,
            energy: String(c.energy),
            expiry: String(NOW + c.expiryDelta),
            sponsor: c.sponsorIsUs ? sponsor : throwawayAccount().address,
            sender: c.senderIsSponsor ? sponsor : sender,
            parameterHex,
          });
          const call = (
            OWNER_CALLS as Record<string, { registry: 'keyRegistry' | 'agentRegistry'; maxEnergy: number }>
          )[c.name];
          const registry = call === undefined ? undefined : TESTNET_REGISTRY[call.registry];
          const allowed =
            c.sponsorIsUs &&
            !c.senderIsSponsor &&
            c.amount === '0' &&
            call !== undefined &&
            registry !== undefined &&
            c.contract.index === registry.index &&
            c.contract.subindex === registry.subindex &&
            (c.name !== 'CIS-8004.setMetadata' ||
              (!c.junkParameter && (OWNER_METADATA_KEYS as readonly string[]).includes(c.key))) &&
            c.energy <= (call?.maxEnergy ?? 0) &&
            c.expiryDelta > 0 &&
            c.expiryDelta <= MAX_OWNER_EXPIRY_SECONDS;
          expect(checkOwnerTransaction(tx, context) === null).toBe(allowed);
        },
      ),
      fuzz(1500),
    );
  });

  it('the reader of a transaction returns null or a record, and never throws, on any JSON value', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const record = parseOwnerTransaction(value);
        expect(record === null || typeof record.sender === 'string').toBe(true);
      }),
      fuzz(1000),
    );
  });

  it('the reader of a metadata parameter returns a key or null, and never throws, on any bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), (bytes) => {
        const hex = Buffer.from(bytes).toString('hex');
        const key = metadataKeyOf(hex);
        expect(key === null || typeof key === 'string').toBe(true);
      }),
      fuzz(1000),
    );
    expect(() => metadataKeyOf('zz')).not.toThrow();
  });

  it('reads back the key of every well-formed parameter, and nothing from one with bytes after the value', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 30 }),
        fc.uint8Array({ maxLength: 100 }),
        fc.uint8Array({ minLength: 1, maxLength: 5 }),
        (key, value, tail) => {
          fc.pre(new TextEncoder().encode(key).length <= 64);
          const good = setMetadataParameter('9806000000000000', key, value);
          expect(metadataKeyOf(good)).toBe(key);
          expect(metadataKeyOf(good + Buffer.from(tail).toString('hex'))).toBeNull();
        },
      ),
      fuzz(300),
    );
  });
});
