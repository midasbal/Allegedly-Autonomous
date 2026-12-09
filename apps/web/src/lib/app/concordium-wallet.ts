import { TESTNET_GENESIS } from './config';
import { AppError, toAppError } from './errors';

// The Concordium Browser Wallet, through the provider it injects as window.concordium. The wallet's helper package is not
// installed here, so this is a minimal typed wrapper written from what is known of its API: connect and
// getMostRecentlySelectedAccount for the account, getSelectedChain for the network, signMessage for the proof of the account
// and sendSponsoredTransaction for the sponsor-first call. Every method is feature-detected, because a version without one is a
// finding for the visitor ("update the wallet"), not a crash. What the wallet really does with each call is checked by the
// first manual run (see the notes).

export type WalletSignature = Record<string, Record<string, string>>;

export interface ConcordiumProvider {
  connect?: () => Promise<string | undefined>;
  requestAccounts?: () => Promise<string[]>;
  getMostRecentlySelectedAccount?: () => Promise<string | undefined>;
  getSelectedChain?: () => Promise<string>;
  signMessage?: (account: string, message: string) => Promise<WalletSignature>;
  sendSponsoredTransaction?: (account: string, transaction: unknown, schema?: unknown) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

declare global {
  interface Window {
    concordium?: ConcordiumProvider;
  }
}

/** The injected provider, waiting a moment for the extension's own "initialized" event. Null when there is none. */
export async function detectConcordium(
  timeoutMs = 1500,
  win: Window = window,
): Promise<ConcordiumProvider | null> {
  if (win.concordium !== undefined) return win.concordium;
  return new Promise((resolve) => {
    const done = (value: ConcordiumProvider | null): void => {
      win.removeEventListener('concordium#initialized', onInit);
      clearTimeout(timer);
      resolve(value);
    };
    const onInit = (): void => done(win.concordium ?? null);
    const timer = setTimeout(() => done(win.concordium ?? null), timeoutMs);
    win.addEventListener('concordium#initialized', onInit, { once: true });
  });
}

export type ChainState = 'testnet' | 'other' | 'unknown';

export interface ConcordiumConnection {
  provider: ConcordiumProvider;
  account: string;
  /** "unknown" when this wallet version cannot say which network it is on: the page then says so, and does not claim testnet. */
  chain: ChainState;
}

export function chainStateOf(selected: unknown): ChainState {
  if (typeof selected !== 'string' || selected === '') return 'unknown';
  return selected.toLowerCase().replace(/^0x/, '').includes(TESTNET_GENESIS) ? 'testnet' : 'other';
}

/** Connects (asking the visitor if the site is not yet allowed), and reads the account and the network. */
export async function connectConcordium(win: Window = window): Promise<ConcordiumConnection> {
  const provider = await detectConcordium(1500, win);
  if (provider === null) throw new AppError('concordium_wallet_missing');
  let account: string | undefined;
  try {
    if (provider.connect !== undefined) account = await provider.connect();
    else if (provider.requestAccounts !== undefined) account = (await provider.requestAccounts())[0];
    else throw new AppError('concordium_method_missing', 'connect');
    if (account === undefined && provider.getMostRecentlySelectedAccount !== undefined)
      account = await provider.getMostRecentlySelectedAccount();
  } catch (error) {
    if (error instanceof AppError) throw error;
    const mapped = toAppError(error, 'concordium_wallet_locked');
    throw mapped.reason === 'user_rejected'
      ? mapped
      : new AppError('concordium_wallet_locked', mapped.detail);
  }
  if (account === undefined || account === '') throw new AppError('concordium_no_account');
  let chain: ChainState = 'unknown';
  if (provider.getSelectedChain !== undefined) {
    try {
      chain = chainStateOf(await provider.getSelectedChain());
    } catch {
      chain = 'unknown';
    }
  }
  if (chain === 'other') throw new AppError('concordium_wrong_network');
  return { provider, account, chain };
}

/** Asks the wallet to sign a text message as the account. The wallet shows the text; the result is the credential and key map. */
export async function signMessageAs(
  provider: ConcordiumProvider,
  account: string,
  message: string,
): Promise<WalletSignature> {
  if (provider.signMessage === undefined) throw new AppError('concordium_method_missing', 'signMessage');
  try {
    return await provider.signMessage(account, message);
  } catch (error) {
    throw toAppError(error, 'signature_malformed');
  }
}

/** Gives the sponsor-signed transaction to the wallet, which adds the sender's signature and submits it: the hash. */
export async function sendSponsored(
  provider: ConcordiumProvider,
  account: string,
  transaction: unknown,
  schema?: unknown,
): Promise<string> {
  if (provider.sendSponsoredTransaction === undefined)
    throw new AppError('concordium_method_missing', 'sendSponsoredTransaction');
  try {
    const answer = await provider.sendSponsoredTransaction(account, transaction, schema);
    const hash =
      typeof answer === 'string' ? answer : (answer as { transactionHash?: unknown } | null)?.transactionHash;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))
      throw new AppError('concordium_method_missing', 'the wallet returned no transaction hash');
    return hash;
  } catch (error) {
    throw toAppError(error, 'transaction_failed_on_chain');
  }
}

/** Subscribes to the wallet's account and network changes. Returns the function that stops listening. */
export function onWalletChange(provider: ConcordiumProvider, listener: () => void): () => void {
  const events = ['accountChanged', 'accountsChanged', 'chainChanged', 'accountDisconnected'];
  for (const event of events) provider.on?.(event, listener);
  return () => {
    for (const event of events) provider.removeListener?.(event, listener);
  };
}
