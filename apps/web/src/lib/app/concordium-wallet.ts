import { detectConcordiumProvider, type WalletApi } from '@concordium/browser-wallet-api-helpers';
import { AccountAddress, Transaction, type AccountTransactionSignature } from '@concordium/web-sdk';
import { TESTNET_GENESIS } from './config';
import { AppError, toAppError } from './errors';

// The Concordium Browser Wallet, through the package Concordium publishes for it (@concordium/browser-wallet-api-helpers 3.3.0),
// with the call shapes of its own type definitions and of Concordium's tutorial for protocol-level sponsored transactions:
//   detectConcordiumProvider(timeout?)                       -> Promise<WalletApi>   (rejects, with no value, when there is no wallet)
//   provider.requestAccounts()                               -> Promise<string[]>    (connect() is deprecated)
//   provider.getMostRecentlySelectedAccount()                -> Promise<string | undefined>
//   provider.getSelectedChain()                              -> Promise<string | undefined>  (the genesis hash; undefined when locked)
//   provider.signMessage(AccountAddress, string)             -> Promise<AccountTransactionSignature>
//   provider.sendSponsoredTransaction(Base58 string, Transaction.Signable)   -> Promise<string>  (the transaction hash; no schema;
//                                                            a STRING account: an AccountAddress object is "not whitelisted", see sendSponsored)
//   provider.on('accountChanged' | 'chainChanged' | 'accountDisconnected', listener)

export type ConcordiumProvider = WalletApi;
export type WalletSignature = AccountTransactionSignature;

export type Detector = (timeoutMs?: number) => Promise<ConcordiumProvider>;

/** The injected provider, waiting a moment for the extension's own "initialized" event. Null when there is none. */
export async function detectConcordium(
  timeoutMs = 3000,
  detect: Detector = detectConcordiumProvider,
): Promise<ConcordiumProvider | null> {
  try {
    return await detect(timeoutMs);
  } catch {
    // the helper rejects with no value when nothing was injected in time
    return null;
  }
}

export interface ConcordiumConnection {
  provider: ConcordiumProvider;
  account: string;
  /** Always testnet: a wallet on another network is refused, and a wallet that does not say is taken as locked. */
  chain: 'testnet';
}

/** Whether the wallet's selected chain (a genesis hash) is Concordium testnet. */
export const isTestnetGenesis = (selected: string): boolean =>
  selected.toLowerCase().replace(/^0x/, '') === TESTNET_GENESIS;

/** Connects (asking the visitor if the site is not yet allowed), then reads the account and the network. */
export async function connectConcordium(
  detect: Detector = detectConcordiumProvider,
): Promise<ConcordiumConnection> {
  const provider = await detectConcordium(3000, detect);
  if (provider === null) throw new AppError('concordium_wallet_missing');
  let accounts: string[];
  let recent: string | undefined;
  try {
    accounts = await provider.requestAccounts();
    recent = await provider.getMostRecentlySelectedAccount();
  } catch (error) {
    const mapped = toAppError(error, 'concordium_wallet_locked');
    throw mapped.reason === 'user_rejected'
      ? mapped
      : new AppError('concordium_wallet_locked', mapped.detail);
  }
  // the wallet's most recently selected account, when it is one the visitor shared; else the first shared account
  const account = recent !== undefined && accounts.includes(recent) ? recent : accounts[0];
  if (account === undefined || account === '') throw new AppError('concordium_no_account');
  let selected: string | undefined;
  try {
    selected = await provider.getSelectedChain();
  } catch {
    selected = undefined;
  }
  // undefined means the wallet is locked or not set up (the package's own documentation)
  if (selected === undefined || selected === '') throw new AppError('concordium_wallet_locked');
  if (!isTestnetGenesis(selected)) throw new AppError('concordium_wrong_network');
  return { provider, account, chain: 'testnet' };
}

const HEX_128 = /^[0-9a-f]{128}$/;

/** The shape the sponsor reads: credential index -> key index -> 128 hex characters. Anything else is refused here, before it is sent. */
export function isMessageSignature(value: unknown): value is WalletSignature {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const credentials = Object.values(value as Record<string, unknown>);
  if (credentials.length === 0) return false;
  return credentials.every(
    (keys) =>
      typeof keys === 'object' &&
      keys !== null &&
      !Array.isArray(keys) &&
      Object.keys(keys).length > 0 &&
      Object.values(keys as Record<string, unknown>).every((s) => typeof s === 'string' && HEX_128.test(s)),
  );
}

/**
 * Asks the wallet to sign a text message as the account: the wallet shows the text. The answer is the credential and key map
 * (`{ "0": { "0": "<128 hex>" } }`) that POST /sponsor/transaction takes as `signature`.
 */
export async function signMessageAs(
  provider: ConcordiumProvider,
  account: string,
  message: string,
): Promise<WalletSignature> {
  let signature: unknown;
  try {
    signature = await provider.signMessage(AccountAddress.fromBase58(account), message);
  } catch (error) {
    // a wallet error is the wallet's own: it is never reported as a malformed signature
    throw toAppError(error, 'wallet_sign_failed');
  }
  if (!isMessageSignature(signature))
    throw new AppError('signature_malformed', 'the wallet answered in an unknown form');
  return signature;
}

/**
 * Gives the sponsor-signed transaction to the wallet, which adds the sender's signature and submits it: the hash.
 * `transaction` is the JSON the sponsor returned. It is read with `Transaction.signableFromJSON` (the header numbers must be
 * integers, which the sponsor's JSON has), and the wallet gets that signable transaction, with no schema.
 *
 * The account goes in as its Base58 STRING here, not as an AccountAddress object (unlike signMessage, which takes either). Found
 * in the first manual run with Concordium Wallet for Web 2.12.2: the wallet's background script checks
 * `storedAllowlist[origin].includes(accountAddress)` against Base58 strings, and the API's sendSponsoredTransaction forwards its
 * accountAddress argument without the normalization signMessage does, so an object never matches and the wallet answers "Site is
 * not whitelisted" for a site that is connected and allowed. A string matches. (The tutorial passes an object; that does not work
 * against this wallet version.)
 */
export async function sendSponsored(
  provider: ConcordiumProvider,
  account: string,
  transaction: unknown,
): Promise<string> {
  let signable: Transaction.Signable;
  try {
    signable = Transaction.signableFromJSON(transaction);
  } catch (error) {
    throw new AppError(
      'malformed_transaction',
      error instanceof Error ? error.message.slice(0, 200) : undefined,
    );
  }
  let hash: unknown;
  try {
    // the canonical Base58 text of the account (fromBase58 refuses anything else), as a string: see the note above
    hash = await provider.sendSponsoredTransaction(AccountAddress.fromBase58(account).address, signable);
  } catch (error) {
    throw toAppError(error, 'wallet_send_failed');
  }
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))
    throw new AppError('wallet_send_failed', 'the wallet returned no transaction hash');
  return hash;
}

/** Subscribes to the wallet's account and network changes. Returns the function that stops listening. */
export function onWalletChange(provider: ConcordiumProvider, listener: () => void): () => void {
  // one call per event: the package types each event's listener separately
  const handler = (): void => listener();
  provider.on('accountChanged', handler);
  provider.on('chainChanged', handler);
  provider.on('accountDisconnected', handler);
  return () => {
    provider.removeListener('accountChanged', handler);
    provider.removeListener('chainChanged', handler);
    provider.removeListener('accountDisconnected', handler);
  };
}
