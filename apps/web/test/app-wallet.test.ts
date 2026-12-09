import { AccountAddress, buildBasicAccountSigner, Transaction } from '@concordium/web-sdk';
import {
  parseOwnerTransaction,
  sponsorSignOwnerTransaction,
  verifyAccountMessage,
} from '@allegedly-autonomous/core';
import { describe, expect, it } from 'vitest';
import {
  connectConcordium,
  detectConcordium,
  isMessageSignature,
  onWalletChange,
  sendSponsored,
  signMessageAs,
} from '../src/lib/app/concordium-wallet';
import { TESTNET_GENESIS } from '../src/lib/app/config';
import { buildUnsignedTransaction } from '../src/lib/app/tx';
import { strictWallet } from './helpers/strict-concordium';

// The Concordium Browser Wallet calls, against a stand-in that has the exact signatures of @concordium/browser-wallet-api-helpers
// 3.3.0 and refuses anything else (a string account, raw JSON, an extra argument).
const SPONSOR = AccountAddress.fromBuffer(new Uint8Array(32).fill(3)).address;
const SENDER = AccountAddress.fromBuffer(new Uint8Array(32).fill(9)).address;
const SPONSOR_KEY = '11'.repeat(32);
const SENDER_KEY = '22'.repeat(32);

async function sponsored(): Promise<Record<string, unknown>> {
  const unsigned = buildUnsignedTransaction({
    sender: SENDER,
    sponsor: SPONSOR,
    contract: { index: '12802', subindex: '0' },
    receiveName: 'CIS-8004.revoke',
    parameterHex: '0a0b0c',
    energy: 3000,
    nonce: 41n,
    expiryEpochSeconds: 1_800_000_360,
  });
  const parsed = parseOwnerTransaction(unsigned, { unsigned: true });
  return sponsorSignOwnerTransaction(parsed!, buildBasicAccountSigner(SPONSOR_KEY));
}

describe('connecting', () => {
  const detectWith = (wallet: ReturnType<typeof strictWallet>) => () => Promise.resolve(wallet.provider);

  it('says the wallet is missing when the helper gives up (it rejects with no value)', async () => {
    expect(await detectConcordium(10, () => Promise.reject(undefined))).toBeNull();
    await expect(connectConcordium(() => Promise.reject(undefined))).rejects.toMatchObject({
      reason: 'concordium_wallet_missing',
    });
  });

  it('connects with requestAccounts, prefers the most recently selected account, and reads testnet', async () => {
    const w = strictWallet({ accounts: [SPONSOR, SENDER], mostRecent: SENDER, chain: TESTNET_GENESIS });
    const c = await connectConcordium(detectWith(w));
    expect(c.account).toBe(SENDER);
    expect(c.chain).toBe('testnet');
    expect(w.calls).toEqual(['requestAccounts']);
  });

  it('takes the first shared account when the most recent one is not shared', async () => {
    const w = strictWallet({ accounts: [SENDER], mostRecent: SPONSOR, chain: TESTNET_GENESIS });
    expect((await connectConcordium(detectWith(w))).account).toBe(SENDER);
  });

  it('says no account when none is shared, locked when the chain is not given, and wrong network for another chain', async () => {
    await expect(
      connectConcordium(detectWith(strictWallet({ accounts: [], chain: TESTNET_GENESIS }))),
    ).rejects.toMatchObject({
      reason: 'concordium_no_account',
    });
    await expect(
      connectConcordium(detectWith(strictWallet({ accounts: [SENDER], chain: undefined }))),
    ).rejects.toMatchObject({
      reason: 'concordium_wallet_locked',
    });
    await expect(
      connectConcordium(detectWith(strictWallet({ accounts: [SENDER], chain: 'ff'.repeat(32) }))),
    ).rejects.toMatchObject({
      reason: 'concordium_wrong_network',
    });
  });

  it('tells a decline from a locked wallet', async () => {
    const declined = strictWallet({ accounts: [SENDER], chain: TESTNET_GENESIS });
    declined.provider.requestAccounts = () =>
      Promise.reject(Object.assign(new Error('User rejected the request'), { code: 4001 }));
    await expect(connectConcordium(() => Promise.resolve(declined.provider))).rejects.toMatchObject({
      reason: 'user_rejected',
    });
    const locked = strictWallet({ accounts: [SENDER], chain: TESTNET_GENESIS });
    locked.provider.requestAccounts = () => Promise.reject(new Error('wallet is locked'));
    await expect(connectConcordium(() => Promise.resolve(locked.provider))).rejects.toMatchObject({
      reason: 'concordium_wallet_locked',
    });
  });

  it('listens for account and chain changes and stops listening', () => {
    const seen: string[] = [];
    const provider = {
      on: (event: string) => seen.push(`on:${event}`),
      removeListener: (event: string) => seen.push(`off:${event}`),
    };
    const stop = onWalletChange(provider as never, () => undefined);
    stop();
    expect(seen).toEqual([
      'on:accountChanged',
      'on:chainChanged',
      'on:accountDisconnected',
      'off:accountChanged',
      'off:chainChanged',
      'off:accountDisconnected',
    ]);
  });
});

describe('signMessage', () => {
  it('passes an AccountAddress and the text, and returns what the sponsor reads: credential, key, 128 hex', async () => {
    const w = strictWallet({ signerKeyHex: SENDER_KEY });
    const signature = await signMessageAs(w.provider, SENDER, 'Allegedly Autonomous sponsor request');
    expect(isMessageSignature(signature)).toBe(true);
    expect(Object.keys(signature)).toEqual(['0']);
    expect(Object.keys(signature[0] ?? {})).toEqual(['0']);
    expect(w.signed).toEqual([{ message: 'Allegedly Autonomous sponsor request' }]);
  });

  it('is accepted by the backend’s own verifier (POST /sponsor/transaction reads it with verifyAccountMessage)', async () => {
    const w = strictWallet({ signerKeyHex: SENDER_KEY });
    const message = 'Allegedly Autonomous sponsor request: challenge c-1';
    const signature = await signMessageAs(w.provider, SENDER, message);
    // the keys a node would report for the account: the public key of the signing key
    const publicKey = await publicKeyOf(SENDER_KEY);
    const keys = {
      accountAddress: SENDER,
      threshold: 1,
      credentials: { '0': { threshold: 1, keys: { '0': { schemeId: 'Ed25519', verifyKey: publicKey } } } },
    };
    expect(await verifyAccountMessage(SENDER, message, signature, keys)).toBe(true);
    // and not for another message or another account
    expect(await verifyAccountMessage(SENDER, `${message} changed`, signature, keys)).toBe(false);
    expect(
      await verifyAccountMessage(SPONSOR, message, signature, { ...keys, accountAddress: SPONSOR }),
    ).toBe(false);
  });

  it('refuses an answer in an unknown form instead of sending it on', async () => {
    for (const bad of [{}, { 0: {} }, { 0: { 0: 'short' } }, { 0: { 0: 'AB'.repeat(64) } }, 'x', null, []]) {
      const w = strictWallet({ signerKeyHex: SENDER_KEY });
      w.provider.signMessage = () => Promise.resolve(bad as never);
      await expect(signMessageAs(w.provider, SENDER, 'm')).rejects.toMatchObject({
        reason: 'signature_malformed',
      });
    }
  });

  it('maps a decline to "you declined"', async () => {
    const w = strictWallet({ signerKeyHex: SENDER_KEY, reject: 'sign' });
    await expect(signMessageAs(w.provider, SENDER, 'm')).rejects.toMatchObject({ reason: 'user_rejected' });
  });

  it('the stand-in itself rejects the shapes the page must not use (so the tests above prove the shape)', async () => {
    const w = strictWallet({ signerKeyHex: SENDER_KEY });
    const sign = w.provider.signMessage as unknown as (...a: unknown[]) => Promise<unknown>;
    expect(() => sign(SENDER, 'm')).toThrow(/not a string/);
    expect(() => sign(AccountAddress.fromBase58(SENDER), 'm', 'extra')).toThrow(/got 3 arguments/);
    expect(() => sign(AccountAddress.fromBase58(SENDER), { schema: 'x', data: 'y' })).toThrow(/string/);
  });
});

describe('sendSponsoredTransaction', () => {
  it('gives the wallet the account as a Base58 STRING and Transaction.signableFromJSON of the sponsor’s JSON, and no schema', async () => {
    const w = strictWallet({});
    const json = await sponsored();
    const hash = await sendSponsored(w.provider, SENDER, json);
    expect(hash).toBe('1'.repeat(64));
    expect(typeof w.received?.account).toBe('string');
    expect(w.received?.account).toBe(SENDER);
    expect(w.received?.transaction.version).toBe(1);
    expect(w.received?.transaction.header.sponsor?.account.address).toBe(SPONSOR);
  });

  it('the sponsor’s JSON has integer header numbers, and a header the SDK cannot read is refused before the wallet is asked', async () => {
    const json = (await sponsored()) as { header: Record<string, unknown> };
    for (const field of ['nonce', 'expiry', 'executionEnergyAmount', 'numSignatures'])
      expect(Number.isInteger(json.header[field]), field).toBe(true);
    const w = strictWallet({});
    // the SDK's own reader refuses the energy as a string ("value is not an integer"), which is why the backend sends integers
    const text = structuredClone(json) as { header: Record<string, unknown> };
    text.header['executionEnergyAmount'] = String(text.header['executionEnergyAmount']);
    await expect(sendSponsored(w.provider, SENDER, text)).rejects.toMatchObject({
      reason: 'malformed_transaction',
    });
    for (const bad of [null, 'x', {}, { ...json, version: 7 }, { ...json, payload: {} }]) {
      await expect(sendSponsored(w.provider, SENDER, bad)).rejects.toMatchObject({
        reason: 'malformed_transaction',
      });
    }
    expect(w.calls).toEqual([]);
  });

  it('the stand-in rejects an AccountAddress object (the wallet’s "Site is not whitelisted"), raw JSON, a third argument and an unsponsored transaction', async () => {
    const w = strictWallet({});
    const send = w.provider.sendSponsoredTransaction as unknown as (...a: unknown[]) => Promise<unknown>;
    const json = await sponsored();
    const signable = Transaction.signableFromJSON(json);
    const object = AccountAddress.fromBase58(SENDER);
    // the bug of Concordium Wallet for Web 2.12.2: an object never matches the allowlist of Base58 strings
    expect(() => send(object, signable)).toThrow(/Site is not whitelisted/);
    expect(() => send(SENDER, json)).toThrow(/raw JSON/);
    expect(() => send(SENDER, signable, { type: 'ModuleSchema', value: 'AAAA' })).toThrow(/no schema/);
    expect(() => send(SENDER)).toThrow(/got 1 arguments/);
    expect(() => send('not an account', signable)).toThrow(/not a Base58/);
    const unsigned = Transaction.signableFromJSON({ ...json, signatures: { sender: {} } });
    expect(() => send(SENDER, unsigned)).toThrow(/sponsor has not signed/);
    // and the right shape goes through
    expect(await send(SENDER, signable)).toBe('1'.repeat(64));
  });

  it('the page never hands the wallet an object: if it did, the wallet’s refusal would show as a send failure', async () => {
    // a wallet that, like 2.12.2, refuses anything but a string account
    const w = strictWallet({});
    const original = w.provider.sendSponsoredTransaction.bind(w.provider) as unknown as (
      ...a: unknown[]
    ) => Promise<string>;
    const seen: unknown[] = [];
    w.provider.sendSponsoredTransaction = ((account: unknown, tx: unknown) => {
      seen.push(account);
      return original(account, tx);
    }) as never;
    await sendSponsored(w.provider, SENDER, await sponsored());
    expect(seen).toEqual([SENDER]);
    expect(seen.every((a) => typeof a === 'string')).toBe(true);
    // and the refusal, when it comes, is reported as the wallet's own message, never as something else
    const refusing = strictWallet({});
    refusing.provider.sendSponsoredTransaction = () => Promise.reject(new Error('Site is not whitelisted'));
    await expect(sendSponsored(refusing.provider, SENDER, await sponsored())).rejects.toMatchObject({
      reason: 'wallet_send_failed',
      detail: 'Site is not whitelisted',
    });
  });

  it('maps a decline to "you declined", other wallet errors to a send failure, and a missing hash to a send failure', async () => {
    const json = await sponsored();
    await expect(
      sendSponsored(strictWallet({ reject: 'send' }).provider, SENDER, json),
    ).rejects.toMatchObject({
      reason: 'user_rejected',
    });
    const broken = strictWallet({});
    broken.provider.sendSponsoredTransaction = () => Promise.reject(new Error('node said no'));
    await expect(sendSponsored(broken.provider, SENDER, json)).rejects.toMatchObject({
      reason: 'wallet_send_failed',
    });
    const empty = strictWallet({});
    empty.provider.sendSponsoredTransaction = () => Promise.resolve('not a hash');
    await expect(sendSponsored(empty.provider, SENDER, json)).rejects.toMatchObject({
      reason: 'wallet_send_failed',
    });
  });
});

/** The public key of an ed25519 private key (hex), as the node reports it for the account. */
async function publicKeyOf(privateKeyHex: string): Promise<string> {
  const { createPrivateKey, createPublicKey } = await import('node:crypto');
  const seed = Buffer.from(privateKeyHex, 'hex');
  // PKCS#8 wrapper of a raw ed25519 seed
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  const publicDer = createPublicKey(createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })).export({
    format: 'der',
    type: 'spki',
  });
  return Buffer.from(publicDer).subarray(-32).toString('hex');
}
