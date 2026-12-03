import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  advertAsExtension,
  buildAdvert,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
  type AdvertPayee,
  type ChainReader,
} from '@allegedly-autonomous/core';
import { throwawayAccount } from '../../../packages/core/test/support/ccd-tx.js';
import {
  newWorld,
  nativeReader,
  type NativeWorld,
} from '../../../packages/core/test/support/native-world.js';
import { runAgent, type AgentOutcome, type PayeePolicy } from '../src/agent.js';
import { CCD_NETWORK, NETWORK } from '../src/config.js';

// The agent's payee check, before it signs. The seller is a hand-made fetch that answers 402 with the requirement and the
// advertisement the test wants, and counts the payments it was handed: a payment that was never signed is never handed over.
const USDC = '0x036CbD53842c5426634e7929541EC2318f3dCF7e';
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
const receiving = throwawayAccount();
const sponsor = throwawayAccount();
const stranger = throwawayAccount();
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const file = (content: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-payee-test-'));
  dirs.push(dir);
  const path = join(dir, 'k');
  writeFileSync(path, content, { mode: 0o600 });
  return path;
};

const sellerWorld = (over: Partial<NativeWorld> = {}): NativeWorld =>
  newWorld({
    agents: {
      [TOKEN]: {
        owner: owner.address,
        wallet: receiving.address,
        externalKey: { namespace: NETWORK, publicKey: sellerKey },
      },
    },
    evmKeys: { [`${NETWORK}|${sellerKey}`]: { owner: owner.address } },
    ...over,
  });
const advertWith = (payee: AdvertPayee | undefined) =>
  buildAdvert({
    policy: { id: 'p', version: '1', allowedNetworks: [NETWORK] },
    paymentNetwork: NETWORK,
    genesisHash: TESTNET_GENESIS_HASH,
    registry: TESTNET_REGISTRY,
    ...(payee ? { payee } : {}),
  });
const goodPayee: AdvertPayee = {
  evm: { namespace: NETWORK, publicKey: sellerKey, agentToken: TOKEN },
  native: { agentToken: TOKEN },
};

interface Seller {
  fetch: typeof fetch;
  requests: number;
  /** Payments handed over (requests that carried a signed payment). */
  payments: number;
}
const sellerOf = (options: {
  network?: string;
  payTo?: string;
  advert?: ReturnType<typeof advertWith> | null;
  extra?: Record<string, unknown>;
}): Seller => {
  const seller: Seller = { requests: 0, payments: 0, fetch: undefined as unknown as typeof fetch };
  const network = options.network ?? NETWORK;
  const required = {
    x402Version: 2,
    error: 'payment required',
    resource: { url: 'http://seller.test/api/ping', description: 'ping', mimeType: 'application/json' },
    accepts: [
      network === NETWORK
        ? {
            scheme: 'exact',
            network,
            asset: USDC,
            amount: '10000',
            payTo: options.payTo ?? sellerEvm.address,
            maxTimeoutSeconds: 60,
            extra: { name: 'USDC', version: '2' },
          }
        : {
            scheme: 'exact',
            network,
            asset: 'CCD',
            amount: '1000',
            payTo: options.payTo ?? receiving.address,
            maxTimeoutSeconds: 60,
            extra: { feePayer: sponsor.address, ...options.extra },
          },
    ],
    extensions:
      options.advert === null || options.advert === undefined
        ? {}
        : { [ACCOUNTABILITY_EXTENSION_KEY]: advertAsExtension(options.advert) },
  };
  seller.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seller.requests++;
    const request = new Request(input, init);
    if (request.headers.get('payment-signature') !== null) {
      seller.payments++;
      return new Response(JSON.stringify({ pong: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', {
      status: 402,
      headers: { 'payment-required': Buffer.from(JSON.stringify(required)).toString('base64') },
    });
  }) as typeof fetch;
  return seller;
};

const run = (
  seller: Seller,
  reader: ChainReader,
  payee?: PayeePolicy,
  extra: Partial<Parameters<typeof runAgent>[0]> = {},
): Promise<AgentOutcome> =>
  runAgent({
    url: 'http://seller.test/api/ping',
    keyFile: file(`${generatePrivateKey()}\n`),
    fetch: seller.fetch,
    reader,
    trustedModules: MODULES,
    // the check of the agent's own key is a different guard: this file is about the payee
    preflight: 'skip',
    ...(payee ? { payee } : {}),
    ...extra,
  });

describe('the agent with payee "require"', () => {
  it('signs and pays when the payee is an Active agent of an owner, and says who, at which block, from which reads', async () => {
    const seller = sellerOf({ advert: advertWith(goodPayee) });
    const outcome = await run(seller, nativeReader(sellerWorld()), 'require');
    expect(outcome.ok).toBe(true);
    expect(seller.payments).toBe(1);
    expect(outcome.payee).toMatchObject({
      policy: 'require',
      checked: true,
      accountable: true,
      reason: 'accountable',
      rail: 'evm',
      payTo: sellerEvm.address,
      owner: owner.address,
      token: TOKEN,
      namespace: NETWORK,
      refused: false,
    });
    expect(outcome.payee.block).toEqual({ height: '1000', hash: 'b'.repeat(64) });
    expect(outcome.payee.reads.map((r) => r.entrypoint)).toEqual(['ownerOfKey', 'agentByExternalReference']);
  });

  it('does not sign when the advertised key does not hash to payTo: an advertisement for another address', async () => {
    const wrong: AdvertPayee = { evm: { namespace: NETWORK, publicKey: otherKey, agentToken: TOKEN } };
    const reader = nativeReader(sellerWorld());
    const seller = sellerOf({ advert: advertWith(wrong) });
    const outcome = await run(seller, reader, 'require');
    expect(outcome).toMatchObject({
      ok: false,
      status: 0,
      body: { error: 'payee_refused', reason: 'payee_not_accountable:payee_key_mismatch' },
    });
    expect(outcome.payee).toMatchObject({ accountable: false, refused: true, reads: [] });
    // nothing was signed and nothing was sent but the first, unpaid request; and no chain read was made
    expect(seller.payments).toBe(0);
    expect(seller.requests).toBe(1);
    expect(reader.calls).toEqual([]);
    expect(outcome.receiptId).toBeNull();
  });

  it.each([
    [
      'a seller whose advertisement names no payee',
      () => sellerOf({ advert: advertWith(undefined) }),
      'payee_not_advertised',
    ],
    ['a seller that advertises nothing at all', () => sellerOf({ advert: null }), 'payee_not_advertised'],
    [
      'a seller that names only a native claim for a payment on the EVM rail',
      () => sellerOf({ advert: advertWith({ native: { agentToken: TOKEN } }) }),
      'payee_rail_not_advertised',
    ],
  ])('does not sign for %s', async (_name, make, reason) => {
    const seller = make();
    const outcome = await run(seller, nativeReader(sellerWorld()), 'require');
    expect(outcome.body).toMatchObject({ error: 'payee_refused', reason: `payee_not_accountable:${reason}` });
    expect(seller.payments).toBe(0);
  });

  it.each([
    ['a key that is not bound', () => sellerWorld({ evmKeys: {}, agents: {} }), 'key_not_bound'],
    [
      'an agent that was revoked',
      () =>
        sellerWorld({
          agents: {
            [TOKEN]: {
              owner: owner.address,
              status: 'Revoked',
              wallet: null,
              externalKey: { namespace: NETWORK, publicKey: sellerKey },
            },
          },
        }),
      'key_bound_no_active_agent',
    ],
  ])('does not sign for %s', async (_name, world, reason) => {
    const seller = sellerOf({ advert: advertWith(goodPayee) });
    const outcome = await run(seller, nativeReader(world()), 'require');
    expect(outcome.body).toMatchObject({ error: 'payee_refused', reason: `payee_not_accountable:${reason}` });
    expect(seller.payments).toBe(0);
  });

  it('does not sign when the chain cannot be read: a payee that cannot be shown accountable is not accepted', async () => {
    const seller = sellerOf({ advert: advertWith(goodPayee) });
    const broken: ChainReader = {
      ...nativeReader(sellerWorld()),
      genesisHash: () => Promise.reject(new Error('node down')),
    };
    const outcome = await run(seller, broken, 'require');
    expect(outcome.body).toMatchObject({ reason: 'payee_not_accountable:chain_unreadable' });
    expect(outcome.payee).toMatchObject({ checked: false, refused: true, reason: 'chain_unreadable' });
    expect(seller.payments).toBe(0);
  });

  it('on the native rail: does not sign when the advertised agent wallet is not payTo, before the SDK is asked for anything', async () => {
    const world = sellerWorld({
      agents: { [TOKEN]: { owner: owner.address, wallet: stranger.address } },
    });
    const seller = sellerOf({ network: CCD_NETWORK, advert: advertWith(goodPayee) });
    const outcome = await run(seller, nativeReader(world), 'require', {
      rail: 'ccd',
      ccd: { keyFile: file(`${'ab'.repeat(32)}\n`), address: stranger.address },
      agentToken: TOKEN,
      keyFile: undefined as never,
    });
    expect(outcome.body).toMatchObject({
      error: 'payee_refused',
      reason: 'payee_not_accountable:wallet_mismatch',
    });
    expect(outcome.payee).toMatchObject({ rail: 'native', accountable: false, refused: true });
    expect(seller.payments).toBe(0);
  });
});

describe('the agent with payee "record" (the default) and "off"', () => {
  it('records that the payee is not accountable and pays anyway', async () => {
    const wrong: AdvertPayee = { evm: { namespace: NETWORK, publicKey: otherKey, agentToken: TOKEN } };
    const seller = sellerOf({ advert: advertWith(wrong) });
    const outcome = await run(seller, nativeReader(sellerWorld()), 'record');
    expect(outcome.ok).toBe(true);
    expect(seller.payments).toBe(1);
    expect(outcome.payee).toMatchObject({
      policy: 'record',
      checked: true,
      accountable: false,
      reason: 'payee_key_mismatch',
      refused: false,
    });
  });

  it('is the default policy', async () => {
    const seller = sellerOf({ advert: advertWith(undefined) });
    const outcome = await run(seller, nativeReader(sellerWorld()));
    expect(outcome.payee.policy).toBe('record');
    expect(outcome.payee.reason).toBe('payee_not_advertised');
    expect(seller.payments).toBe(1);
  });

  it('pays and records chain_unreadable when it cannot read the chain', async () => {
    const seller = sellerOf({ advert: advertWith(goodPayee) });
    const broken: ChainReader = {
      ...nativeReader(sellerWorld()),
      genesisHash: () => Promise.reject(new Error('node down')),
    };
    const outcome = await run(seller, broken, 'record');
    expect(outcome.ok).toBe(true);
    expect(outcome.payee).toMatchObject({ checked: false, accountable: false, reason: 'chain_unreadable' });
  });

  it('"off" checks nothing and reads nothing', async () => {
    const reader = nativeReader(sellerWorld());
    const seller = sellerOf({ advert: advertWith(goodPayee) });
    const outcome = await run(seller, reader, 'off');
    expect(outcome.ok).toBe(true);
    expect(outcome.payee).toMatchObject({ policy: 'off', checked: false, reason: 'not_checked' });
    expect(reader.calls).toEqual([]);
  });
});
