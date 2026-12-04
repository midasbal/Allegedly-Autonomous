import { describe, expect, it } from 'vitest';
import {
  OWNER_CALLS,
  checkOwnerTransaction,
  metadataKeyOf,
  ownerEnergyBound,
  ownerLargestWorstCaseFeeMicroCcd,
  ownerSignableJson,
  ownerWorstCaseFeeMicroCcd,
  parseOwnerTransaction,
  verifyOwnerSenderSignature,
  type OwnerTransactionRecord,
} from '../src/owner-tx.js';
import { TESTNET_REGISTRY } from '../src/registry.js';
import { buildOwnerTx, setMetadataParameter } from './support/owner-tx.js';
import { clone, throwawayAccount } from './support/ccd-tx.js';

// What the sponsor may co-sign, judged from the signed transaction alone: exactly four calls on exactly the two trusted
// registries, nothing else, within an energy cap and an expiry window.
const NOW = 2_000_000_000;
const sender = throwawayAccount();
const stranger = throwawayAccount();
const sponsor = throwawayAccount();
const KEY_REGISTRY = TESTNET_REGISTRY.keyRegistry;
const AGENT_REGISTRY = TESTNET_REGISTRY.agentRegistry;
const context = { sponsor: sponsor.address, registry: TESTNET_REGISTRY, nowUnix: NOW };
// recorded from the live schema encoder (the CIS-8004 module's embedded schema):setMetadata(9806..., "aa/mandate", 010203)
const LIVE_SET_METADATA = '0898060000000000000a00000061612f6d616e6461746503000000010203';

const make = async (over: Partial<Parameters<typeof buildOwnerTx>[0]> = {}) =>
  buildOwnerTx({ sender, sponsor: sponsor.address, expiry: NOW + 300, ...over });
const parsed = async (
  over: Partial<Parameters<typeof buildOwnerTx>[0]> = {},
): Promise<OwnerTransactionRecord> => {
  const record = parseOwnerTransaction(await make(over));
  expect(record).not.toBeNull();
  return record!;
};
const callOf = (name: keyof typeof OWNER_CALLS) => ({
  receiveName: name,
  contract: OWNER_CALLS[name].registry === 'keyRegistry' ? KEY_REGISTRY : AGENT_REGISTRY,
});

describe('the four calls a sponsor co-signs', () => {
  it.each(Object.keys(OWNER_CALLS) as (keyof typeof OWNER_CALLS)[])(
    '%s on its own registry is allowed',
    async (name) => {
      const tx = await parsed({
        ...callOf(name),
        parameterHex: name === 'CIS-8004.setMetadata' ? LIVE_SET_METADATA : '0102',
        energy: OWNER_CALLS[name].maxEnergy,
      });
      expect(checkOwnerTransaction(tx, context)).toBeNull();
    },
  );

  it('the live setMetadata parameter reads as the mandate key; the attestation key too; no other key', () => {
    expect(metadataKeyOf(LIVE_SET_METADATA)).toBe('aa/mandate');
    expect(
      metadataKeyOf(setMetadataParameter('9806000000000000', 'aa/attestation', new Uint8Array(75))),
    ).toBe('aa/attestation');
    expect(metadataKeyOf(setMetadataParameter('9806000000000000', 'aa/other', new Uint8Array(3)))).toBe(
      'aa/other',
    );
  });
});

describe('what the sponsor refuses, before any chain read and before it signs', () => {
  const table: [string, Partial<Parameters<typeof buildOwnerTx>[0]>, string][] = [
    ['a plain CCD amount on a registry call', { amount: 1n }, 'amount_not_zero'],
    [
      'a contract that is not one of the two registries',
      { contract: { index: '1', subindex: '0' } },
      'contract_not_trusted',
    ],
    [
      'an entrypoint the sponsor does not know',
      { ...callOf('CIS-8004.register'), receiveName: 'CIS-8004.transfer' },
      'entrypoint_not_allowed',
    ],
    [
      'another entrypoint of the right registry (a revoke)',
      { receiveName: 'CIS-8.revoke' },
      'entrypoint_not_allowed',
    ],
    [
      'an allowed entrypoint name on the other registry',
      { receiveName: 'CIS-8004.register' },
      'entrypoint_not_allowed',
    ],
    [
      'a CIS-8 name on the agent registry',
      { ...callOf('CIS-8004.register'), receiveName: 'CIS-8.registerExternalKey' },
      'entrypoint_not_allowed',
    ],
    [
      'a registry whose instance has another subindex',
      { contract: { index: KEY_REGISTRY.index, subindex: '1' } },
      'contract_not_trusted',
    ],
    [
      'an energy above the cap of the call',
      { energy: OWNER_CALLS['CIS-8.registerExternalKey'].maxEnergy + 1 },
      'energy_too_high',
    ],
    ['an energy of a million', { energy: 1_000_000 }, 'energy_too_high'],
    ['a transaction that has expired', { expiry: NOW }, 'expired'],
    ['a transaction valid for far too long', { expiry: NOW + 601 }, 'expiry_too_far'],
    ['another sponsor', { sponsor: throwawayAccount().address }, 'sponsor_not_fee_payer'],
    ['the sponsor as its own sender', { sender: sponsor, sponsor: sponsor.address }, 'sender_is_sponsor'],
  ];
  it.each(table)('%s', async (_name, over, reason) => {
    const tx = await parsed({
      // the default call is the key registry's registerExternalKey; a case names what it changes
      ...over,
    });
    expect(checkOwnerTransaction(tx, context)).toBe(reason);
  });

  it('a metadata write that is not the mandate or the attestation, and one that is not a parameter at all', async () => {
    const other = await parsed({
      ...callOf('CIS-8004.setMetadata'),
      parameterHex: setMetadataParameter('9806000000000000', 'aa/card', new Uint8Array(3)),
    });
    expect(checkOwnerTransaction(other, context)).toBe('metadata_key_not_allowed');
    for (const junk of [
      '',
      '00',
      'ff'.repeat(10),
      `${LIVE_SET_METADATA}00`,
      LIVE_SET_METADATA.slice(0, -2),
    ]) {
      const tx = await parsed({ ...callOf('CIS-8004.setMetadata'), parameterHex: junk });
      expect(checkOwnerTransaction(tx, context)).toBe('parameter_malformed');
    }
  });

  it('does not take a sponsor that asks for more than one signature', async () => {
    const json = clone(await make());
    (json['header'] as any).sponsor.numSignatures = 2;
    const tx = parseOwnerTransaction(json)!;
    expect(checkOwnerTransaction(tx, context)).toBe('sponsor_signatures_not_one');
  });
});

describe('the strict reader', () => {
  it('reads what the SDK writes, with every number as a decimal string', async () => {
    const tx = await parsed({ ...callOf('CIS-8004.register'), energy: 4000, nonce: 7, expiry: NOW + 100 });
    expect(tx).toMatchObject({
      sender: sender.address,
      sponsor: sponsor.address,
      nonce: '7',
      expiry: String(NOW + 100),
      energy: '4000',
      numSignatures: '1',
      sponsorNumSignatures: '1',
      amount: '0',
      contract: AGENT_REGISTRY,
      receiveName: 'CIS-8004.register',
    });
    expect(tx.senderSignatures).toHaveLength(1);
  });

  it.each<[string, (j: Record<string, any>) => void]>([
    ['another version', (j) => void (j['version'] = 0)],
    ['an unknown top-level field', (j) => void (j['extra'] = 1)],
    ['an unknown header field', (j) => void (j['header']['extra'] = 1)],
    [
      'a payload that is a transfer',
      (j) => void (j['payload'] = { type: 'transfer', toAddress: sponsor.address, amount: '1000000' }),
    ],
    ['a payload that is a contract init', (j) => void (j['payload'].type = 'initContract')],
    ['an unknown payload field', (j) => void (j['payload'].extra = 1)],
    [
      'a sponsor signature already present',
      (j) => void (j['signatures'].sponsor = { 0: { 0: 'ab'.repeat(64) } }),
    ],
    ['no sender signature', (j) => void (j['signatures'].sender = {})],
    ['a signature that is not 64 bytes of hex', (j) => void (j['signatures'].sender['0']['0'] = 'zz')],
    ['a signature count that does not match', (j) => void (j['header'].numSignatures = 2)],
    ['a sender that is not an address', (j) => void (j['header'].sender = 'not an address')],
    ['a nonce that is negative', (j) => void (j['header'].nonce = '-1')],
    ['a parameter that is not hex', (j) => void (j['payload'].message = 'xyz')],
    ['a parameter longer than 2,048 bytes', (j) => void (j['payload'].message = '00'.repeat(2049))],
    ['a receive name with a space', (j) => void (j['payload'].receiveName = 'CIS-8.register External')],
  ])('refuses %s', async (_name, change) => {
    const json = clone(await make());
    change(json);
    expect(parseOwnerTransaction(json)).toBeNull();
  });

  it('never throws, whatever it is given', () => {
    for (const v of [null, undefined, 1, 'x', [], {}, { version: 1 }, { version: 1, header: null }])
      expect(parseOwnerTransaction(v)).toBeNull();
  });
});

describe('the sender signature', () => {
  it('verifies against the keys the chain holds for the sender, and against nothing else', async () => {
    const tx = await parsed();
    expect(await verifyOwnerSenderSignature(tx, sender.keys)).toBe(true);
    expect(await verifyOwnerSenderSignature(tx, stranger.keys)).toBe(false);
    expect(await verifyOwnerSenderSignature(tx, null)).toBe(false);
    // signed with a key the sender does not hold
    const forged = await parsed({ signWith: stranger });
    expect(await verifyOwnerSenderSignature(forged, sender.keys)).toBe(false);
  });

  it('does not survive a change to anything the sender signed', async () => {
    const base = await make();
    for (const change of [
      (j: Record<string, any>) => void (j['payload'].message = '0103'),
      (j: Record<string, any>) => void (j['payload'].receiveName = 'CIS-8004.register'),
      (j: Record<string, any>) => void (j['header'].nonce = '2'),
      (j: Record<string, any>) => void (j['header'].executionEnergyAmount = '3001'),
      (j: Record<string, any>) => void (j['header'].sponsor.account = throwawayAccount().address),
    ]) {
      const json = clone(base);
      change(json);
      const tx = parseOwnerTransaction(json)!;
      expect(await verifyOwnerSenderSignature(tx, sender.keys)).toBe(false);
    }
  });
});

describe('the fee the sponsor reserves', () => {
  const rate = { numerator: '8960', denominator: '1' };
  it('is the SDK energy cost of the transaction as signed, at the price of energy, plus a quarter', async () => {
    const tx = await parsed({ energy: 4000 });
    const bound = ownerEnergyBound(tx)!;
    // 4,000 signed plus the cost of its size and its two signatures (350 measured for a small parameter)
    expect(bound).toBeGreaterThan(4000n);
    expect(bound).toBeLessThan(4600n);
    expect(ownerWorstCaseFeeMicroCcd(tx, rate)).toBe((bound * 8960n * 125n + 99n) / 100n);
  });

  it('grows with what is signed: a bigger energy limit and a bigger parameter both cost more', async () => {
    const small = ownerWorstCaseFeeMicroCcd(await parsed({ energy: 2000 }), rate)!;
    const more = ownerWorstCaseFeeMicroCcd(await parsed({ energy: 6000 }), rate)!;
    const longer = ownerWorstCaseFeeMicroCcd(
      await parsed({ energy: 2000, parameterHex: '00'.repeat(1500) }),
      rate,
    )!;
    expect(more).toBeGreaterThan(small);
    expect(longer).toBeGreaterThan(small);
  });

  it('is never above the largest worst case the service sizes its default budget by, for any call it lets through', async () => {
    const largest = ownerLargestWorstCaseFeeMicroCcd(rate);
    for (const name of Object.keys(OWNER_CALLS) as (keyof typeof OWNER_CALLS)[]) {
      const tx = await parsed({
        ...callOf(name),
        energy: OWNER_CALLS[name].maxEnergy,
        parameterHex:
          name === 'CIS-8004.setMetadata'
            ? setMetadataParameter('9806000000000000', 'aa/mandate', new Uint8Array(486))
            : '00'.repeat(2048),
      });
      expect(ownerWorstCaseFeeMicroCcd(tx, rate)!).toBeLessThanOrEqual(largest);
    }
  });

  it('reads back through the SDK to the same transaction the sponsor will sign', async () => {
    const tx = await parsed({ ...callOf('CIS-8004.register'), energy: 3500 });
    const json = ownerSignableJson(tx) as Record<string, any>;
    expect(json['header'].sponsor).toEqual({ account: sponsor.address, numSignatures: 1 });
    expect(json['payload']).toMatchObject({ type: 'update', amount: '0', receiveName: 'CIS-8004.register' });
    expect(await verifyOwnerSenderSignature(tx, sender.keys)).toBe(true);
  });
});
