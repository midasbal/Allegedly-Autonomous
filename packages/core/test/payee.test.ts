import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  ADVERT_SCHEMA,
  buildAdvert,
  parseAdvert,
  type AccountabilityAdvert,
  type AdvertPayee,
} from '../src/accountability.js';
import { bytesToHex, hexToBytes } from '../src/bytes.js';
import { compressPublicKey } from '../src/payment.js';
import { addressOfCompressedKey, resolvePayee } from '../src/payee.js';
import { TESTNET_GENESIS_HASH, TESTNET_REGISTRY } from '../src/registry.js';
import { throwawayAccount } from './support/ccd-tx.js';
import { newWorld, nativeReader, type NativeWorld } from './support/native-world.js';

// Payee resolution over a constructed chain: the address the agent is about to pay, and the agent the seller says stands behind it.
const NETWORK_EVM = 'eip155:84532';
const NETWORK_CCD = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const TOKEN = '9a06000000000000';
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};

const sellerEvm = privateKeyToAccount(generatePrivateKey());
const sellerKey = bytesToHex(compressPublicKey(hexToBytes(sellerEvm.publicKey)));
const otherEvm = privateKeyToAccount(generatePrivateKey());
const otherKey = bytesToHex(compressPublicKey(hexToBytes(otherEvm.publicKey)));
const owner = throwawayAccount();
const otherOwner = throwawayAccount();
const receiving = throwawayAccount();
const stranger = throwawayAccount();

const payee: AdvertPayee = {
  evm: { namespace: NETWORK_EVM, publicKey: sellerKey, agentToken: TOKEN },
  native: { agentToken: TOKEN },
};
/** The advertisement of a seller with this payee claim; null: a seller that names none. */
const advertOf = (p: AdvertPayee | null = payee): AccountabilityAdvert =>
  buildAdvert({
    policy: { id: 'p', version: '1', allowedNetworks: [NETWORK_EVM] },
    paymentNetwork: NETWORK_EVM,
    genesisHash: TESTNET_GENESIS_HASH,
    registry: TESTNET_REGISTRY,
    ...(p ? { payee: p } : {}),
  });

/** The seller as the chain has it: its key bound to the owner, an Active agent of that owner behind the key, and the wallet. */
const sellerWorld = (over: Partial<NativeWorld> = {}): NativeWorld =>
  newWorld({
    agents: {
      [TOKEN]: {
        owner: owner.address,
        wallet: receiving.address,
        externalKey: { namespace: NETWORK_EVM, publicKey: sellerKey },
      },
    },
    evmKeys: { [`${NETWORK_EVM}|${sellerKey}`]: { owner: owner.address } },
    ...over,
  });

const evm = (world: NativeWorld, over: Partial<Parameters<typeof resolvePayee>[0]> = {}) => {
  const reader = nativeReader(world);
  return {
    reader,
    run: () =>
      resolvePayee({
        reader,
        advert: advertOf(),
        network: NETWORK_EVM,
        payTo: sellerEvm.address,
        trustedModules: MODULES,
        ...over,
      }),
  };
};
const native = (world: NativeWorld, over: Partial<Parameters<typeof resolvePayee>[0]> = {}) => {
  const reader = nativeReader(world);
  return {
    reader,
    run: () =>
      resolvePayee({
        reader,
        advert: advertOf(),
        network: NETWORK_CCD,
        payTo: receiving.address,
        trustedModules: MODULES,
        ...over,
      }),
  };
};

describe('the EVM payee', () => {
  it('is accountable: the key hashes to payTo, is bound to an owner, and an Active agent of that owner stands behind it', async () => {
    const r = await evm(sellerWorld()).run();
    expect(r).toMatchObject({
      rail: 'evm',
      accountable: true,
      reason: 'accountable',
      owner: owner.address,
      token: TOKEN,
      namespace: NETWORK_EVM,
    });
    expect(r.block).toEqual({ height: '1000', hash: 'b'.repeat(64) });
    // the reads it made are recorded with their bytes: the key's owner and the agent behind the key
    expect(r.reads.map((x) => x.entrypoint)).toEqual(['ownerOfKey', 'agentByExternalReference']);
    expect(r.reads.every((x) => x.parameterHex.length > 0 && x.returnHex.length > 0)).toBe(true);
  });

  it('reads nothing when the advertised key does not hash to payTo: the claim cannot hold, whatever the chain says', async () => {
    const run = evm(sellerWorld(), { payTo: otherEvm.address });
    const r = await run.run();
    expect(r).toMatchObject({ accountable: false, reason: 'payee_key_mismatch', reads: [], block: null });
    expect(run.reader.calls).toEqual([]);
  });

  it('refuses a key that is not a point on the curve, as a key that does not hash to payTo', async () => {
    const bad: AdvertPayee = {
      evm: { namespace: NETWORK_EVM, publicKey: `02${'00'.repeat(32)}`, agentToken: TOKEN },
    };
    const run = evm(sellerWorld(), { advert: advertOf(bad) });
    expect(await run.run()).toMatchObject({ accountable: false, reason: 'payee_key_mismatch' });
    expect(addressOfCompressedKey(`02${'00'.repeat(32)}`)).toBeNull();
  });

  it('compares payTo without regard to case', async () => {
    const r = await evm(sellerWorld(), { payTo: sellerEvm.address.toLowerCase() }).run();
    expect(r.accountable).toBe(true);
  });

  it('refuses a namespace that is not the payment network', async () => {
    const other: AdvertPayee = { evm: { namespace: 'eip155:1', publicKey: sellerKey, agentToken: TOKEN } };
    const run = evm(sellerWorld(), { advert: advertOf(other) });
    expect(await run.run()).toMatchObject({ accountable: false, reason: 'payee_namespace_mismatch' });
    expect(run.reader.calls).toEqual([]);
  });

  it('refuses a key that is not bound (key_not_bound) and one that is not bound under the payment namespace', async () => {
    expect(await evm(sellerWorld({ evmKeys: {}, agents: {} })).run()).toMatchObject({
      accountable: false,
      reason: 'key_not_bound',
    });
    const elsewhere = sellerWorld({
      evmKeys: { [`eip155:1|${sellerKey}`]: { owner: owner.address } },
      agents: {
        [TOKEN]: {
          owner: owner.address,
          wallet: null,
          externalKey: { namespace: 'eip155:1', publicKey: sellerKey },
        },
      },
    });
    expect(await evm(elsewhere).run()).toMatchObject({ accountable: false, reason: 'key_not_bound' });
  });

  it('refuses a bound key with no Active agent behind it, and a revoked agent', async () => {
    const noAgent = sellerWorld({ agents: {} });
    expect(await evm(noAgent).run()).toMatchObject({
      accountable: false,
      reason: 'key_bound_no_active_agent',
    });
    const revoked = sellerWorld({
      agents: {
        [TOKEN]: {
          owner: owner.address,
          status: 'Revoked',
          wallet: null,
          externalKey: { namespace: NETWORK_EVM, publicKey: sellerKey },
        },
      },
    });
    expect(await evm(revoked).run()).toMatchObject({
      accountable: false,
      reason: 'key_bound_no_active_agent',
    });
  });

  it('refuses an agent of another owner than the key owner', async () => {
    const mixed = sellerWorld({
      agents: {
        [TOKEN]: {
          owner: otherOwner.address,
          wallet: null,
          externalKey: { namespace: NETWORK_EVM, publicKey: sellerKey },
        },
      },
    });
    const r = await evm(mixed).run();
    expect(r.accountable).toBe(false);
    expect(r.reason).toBe('owner_mismatch');
  });

  it('refuses an agent token other than the one the seller named: the claim is about THAT agent', async () => {
    const claimed: AdvertPayee = {
      evm: { namespace: NETWORK_EVM, publicKey: sellerKey, agentToken: '1111000000000000' },
    };
    expect(await evm(sellerWorld(), { advert: advertOf(claimed) }).run()).toMatchObject({
      accountable: false,
      reason: 'payee_token_mismatch',
    });
  });

  it('does not accept a key bound to someone else because it hashes to payTo of another seller', async () => {
    // the other key IS bound, to an Active agent; but the address being paid is the seller's: the claim names the other key
    const world = sellerWorld({
      evmKeys: { [`${NETWORK_EVM}|${otherKey}`]: { owner: otherOwner.address } },
    });
    const claimOther: AdvertPayee = {
      evm: { namespace: NETWORK_EVM, publicKey: otherKey, agentToken: TOKEN },
    };
    expect(await evm(world, { advert: advertOf(claimOther) }).run()).toMatchObject({
      accountable: false,
      reason: 'payee_key_mismatch',
    });
  });

  it('refuses registries whose modules this agent does not trust, and another network, without a verdict from them', async () => {
    const untrusted = { keyRegistry: [], agentRegistry: [] };
    expect(await evm(sellerWorld(), { trustedModules: untrusted }).run()).toMatchObject({
      accountable: false,
      reason: 'module_untrusted',
    });
    const wrongNet = { ...advertOf(), concordium: { ...advertOf().concordium, genesisHash: 'f'.repeat(64) } };
    expect(await evm(sellerWorld(), { advert: wrongNet }).run()).toMatchObject({
      accountable: false,
      reason: 'payee_other_network',
    });
  });
});

describe('the native payee', () => {
  it('is accountable: the agent is Active and its registered wallet is payTo', async () => {
    const r = await native(sellerWorld()).run();
    expect(r).toMatchObject({
      rail: 'native',
      accountable: true,
      reason: 'accountable',
      owner: owner.address,
      token: TOKEN,
      namespace: null,
    });
    expect(r.reads.map((x) => x.entrypoint)).toEqual(['agentOf', 'getAgentWallet']);
  });

  it('refuses a payTo that is not the agent wallet', async () => {
    expect(await native(sellerWorld(), { payTo: stranger.address }).run()).toMatchObject({
      accountable: false,
      reason: 'wallet_mismatch',
    });
  });

  it('refuses an agent with no wallet, a revoked agent (without reading its wallet) and a token with no agent', async () => {
    const noWallet = sellerWorld({
      agents: { [TOKEN]: { owner: owner.address, wallet: null } },
    });
    expect(await native(noWallet).run()).toMatchObject({ accountable: false, reason: 'wallet_mismatch' });
    const revoked = sellerWorld({
      agents: { [TOKEN]: { owner: owner.address, status: 'Revoked', wallet: receiving.address } },
    });
    const run = native(revoked);
    expect(await run.run()).toMatchObject({ accountable: false, reason: 'key_bound_no_active_agent' });
    expect(run.reader.calls).not.toContain('invoke:getAgentWallet');
    expect(await native(sellerWorld({ agents: {} })).run()).toMatchObject({
      accountable: false,
      reason: 'wallet_mismatch',
    });
  });
});

describe('what the seller did not advertise', () => {
  it('no payee at all, and a payee with no claim for this rail: not accountable, and nothing is read', async () => {
    const none = native(sellerWorld(), { advert: advertOf(null) });
    expect(await none.run()).toMatchObject({ accountable: false, reason: 'payee_not_advertised', reads: [] });
    expect(none.reader.calls).toEqual([]);
    const evmOnly = native(sellerWorld(), { advert: advertOf({ evm: payee.evm! }) });
    expect(await evmOnly.run()).toMatchObject({ accountable: false, reason: 'payee_rail_not_advertised' });
    const nativeOnly = evm(sellerWorld(), { advert: advertOf({ native: payee.native! }) });
    expect(await nativeOnly.run()).toMatchObject({ accountable: false, reason: 'payee_rail_not_advertised' });
  });
});

describe('the advertised payee', () => {
  it('is static: the same configuration gives the same advertisement, byte for byte', () => {
    expect(JSON.stringify(advertOf())).toBe(JSON.stringify(advertOf()));
    expect(advertOf().payee).toEqual(payee);
    expect(advertOf(null).payee).toBeNull();
  });

  it('is read back exactly by the strict parser, in the advertisement and in the extension form', () => {
    const parsed = parseAdvert(advertOf());
    expect(parsed).toMatchObject({ ok: true });
    expect(parsed.ok && parsed.advert.payee).toEqual(payee);
    expect(parseAdvert({ info: advertOf(), schema: ADVERT_SCHEMA })).toMatchObject({ ok: true });
    expect(parseAdvert(advertOf(null))).toMatchObject({ ok: true });
  });

  it.each<[string, (a: Record<string, any>) => void]>([
    ['an empty payee', (a) => void (a['payee'] = {})],
    ['a payee that is a string', (a) => void (a['payee'] = '0x1111111111111111111111111111111111111111')],
    ['an unknown rail', (a) => void (a['payee']['solana'] = { agentToken: TOKEN })],
    ['an unknown field in the evm claim', (a) => void (a['payee']['evm']['extra'] = 1)],
    ['an evm claim with no key', (a) => void delete a['payee']['evm']['publicKey']],
    ['an uncompressed key', (a) => void (a['payee']['evm']['publicKey'] = `04${'ab'.repeat(64)}`)],
    ['an upper-case key', (a) => void (a['payee']['evm']['publicKey'] = sellerKey.toUpperCase())],
    ['a bare eip155 namespace', (a) => void (a['payee']['evm']['namespace'] = 'eip155')],
    [
      'a namespace of another family',
      (a) => void (a['payee']['evm']['namespace'] = 'ccd:4221332d34e1694168c2a0c0b3fd0f27'),
    ],
    ['a token that is not 16 hex characters', (a) => void (a['payee']['native']['agentToken'] = '9a06')],
    ['a number for a token', (a) => void (a['payee']['native']['agentToken'] = 9)],
    [
      'an unknown field in the native claim',
      (a) => void (a['payee']['native']['wallet'] = receiving.address),
    ],
  ])('refuses %s', (_name, change) => {
    const forged = structuredClone(advertOf()) as unknown as Record<string, any>;
    change(forged);
    expect(parseAdvert(forged).ok).toBe(false);
  });
});
