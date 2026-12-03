import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { buildAdvert, parseAdvert } from '../../src/accountability.js';
import { bytesToHex, hexToBytes } from '../../src/bytes.js';
import { compressPublicKey } from '../../src/payment.js';
import { resolvePayee } from '../../src/payee.js';
import { TESTNET_GENESIS_HASH, TESTNET_REGISTRY } from '../../src/registry.js';
import { throwawayAccount } from '../support/ccd-tx.js';
import { announce, fuzz } from '../support/fuzz.js';
import { newWorld, nativeReader } from '../support/native-world.js';

announce('payee.fuzz');

// Properties of payee resolution. For every combination of what the chain holds and what the seller claims, the payee is
// accountable exactly when every part of the claim holds, and a claim that cannot hold on its face costs no chain read.
const NETWORK_EVM = 'eip155:84532';
const NETWORK_CCD = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const TOKEN = '9a06000000000000';
const OTHER_TOKEN = '1111000000000000';
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};
const seller = privateKeyToAccount(generatePrivateKey());
const sellerKey = bytesToHex(compressPublicKey(hexToBytes(seller.publicKey)));
const other = privateKeyToAccount(generatePrivateKey());
const owner = throwawayAccount();
const otherOwner = throwawayAccount();
const receiving = throwawayAccount();
const stranger = throwawayAccount();

const advertWith = (payee: Parameters<typeof buildAdvert>[0]['payee']) =>
  buildAdvert({
    policy: { id: 'p', version: '1', allowedNetworks: [NETWORK_EVM] },
    paymentNetwork: NETWORK_EVM,
    genesisHash: TESTNET_GENESIS_HASH,
    registry: TESTNET_REGISTRY,
    ...(payee ? { payee } : {}),
  });

describe('payee resolution, over every combination of the chain and the claim', () => {
  it('EVM: accountable exactly when the key hashes to payTo, the namespace is the payment network, the key is bound, an Active agent of the same owner stands behind it, and it is the agent named', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          payToIsKeyAddress: fc.boolean(),
          namespaceIsPayment: fc.boolean(),
          bound: fc.boolean(),
          agent: fc.constantFrom<'none' | 'active' | 'revoked'>('none', 'active', 'revoked'),
          sameOwner: fc.boolean(),
          namedToken: fc.boolean(),
        }),
        async (c) => {
          const claimNamespace = c.namespaceIsPayment ? NETWORK_EVM : 'eip155:1';
          const world = newWorld({
            agents:
              c.agent === 'none'
                ? {}
                : {
                    [TOKEN]: {
                      owner: c.sameOwner ? owner.address : otherOwner.address,
                      status: c.agent === 'active' ? 'Active' : 'Revoked',
                      wallet: null,
                      externalKey: { namespace: NETWORK_EVM, publicKey: sellerKey },
                    },
                  },
            evmKeys: c.bound ? { [`${NETWORK_EVM}|${sellerKey}`]: { owner: owner.address } } : {},
          });
          const reader = nativeReader(world);
          const result = await resolvePayee({
            reader,
            advert: advertWith({
              evm: {
                namespace: claimNamespace,
                publicKey: sellerKey,
                agentToken: c.namedToken ? TOKEN : OTHER_TOKEN,
              },
            }),
            network: NETWORK_EVM,
            payTo: c.payToIsKeyAddress ? seller.address : other.address,
            trustedModules: MODULES,
          });
          const expected =
            c.payToIsKeyAddress &&
            c.namespaceIsPayment &&
            c.bound &&
            c.agent === 'active' &&
            c.sameOwner &&
            c.namedToken;
          expect(result.accountable).toBe(expected);
          expect(result.reason === 'accountable').toBe(expected);
          // an accountable payee names its owner and token; one that is not names neither
          expect(result.owner !== null && result.token !== null).toBe(expected);
          // a claim that cannot hold on its face is never looked up on chain
          if (!c.payToIsKeyAddress || !c.namespaceIsPayment) expect(reader.calls).toEqual([]);
        },
      ),
      fuzz(300),
    );
  });

  it('native: accountable exactly when the agent is Active and its registered wallet is payTo', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          agent: fc.constantFrom<'none' | 'active' | 'revoked'>('none', 'active', 'revoked'),
          wallet: fc.constantFrom<'payTo' | 'stranger' | 'none'>('payTo', 'stranger', 'none'),
        }),
        async (c) => {
          const world = newWorld({
            agents:
              c.agent === 'none'
                ? {}
                : {
                    [TOKEN]: {
                      owner: owner.address,
                      status: c.agent === 'active' ? 'Active' : 'Revoked',
                      wallet:
                        c.wallet === 'payTo'
                          ? receiving.address
                          : c.wallet === 'stranger'
                            ? stranger.address
                            : null,
                    },
                  },
          });
          const result = await resolvePayee({
            reader: nativeReader(world),
            advert: advertWith({ native: { agentToken: TOKEN } }),
            network: NETWORK_CCD,
            payTo: receiving.address,
            trustedModules: MODULES,
          });
          expect(result.accountable).toBe(c.agent === 'active' && c.wallet === 'payTo');
        },
      ),
      fuzz(200),
    );
  });

  it('the strict parser never throws on any value, and what it accepts as a payee has only the known claims', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const base = structuredClone(advertWith({ native: { agentToken: TOKEN } })) as unknown as Record<
          string,
          unknown
        >;
        base['payee'] = value;
        const parsed = parseAdvert(base);
        if (parsed.ok && parsed.advert.payee !== null) {
          expect(Object.keys(parsed.advert.payee).every((k) => k === 'evm' || k === 'native')).toBe(true);
        }
      }),
      fuzz(500),
    );
  });
});
