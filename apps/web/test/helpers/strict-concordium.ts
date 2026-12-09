import { AccountAddress, Transaction, buildBasicAccountSigner, signMessage } from '@concordium/web-sdk';
import type { ConcordiumProvider } from '../../src/lib/app/concordium-wallet';

// A stand-in for the Concordium Browser Wallet that is as strict as the real signatures: it REJECTS a call that does not have the
// shapes of @concordium/browser-wallet-api-helpers 3.3.0 and of Concordium's sponsored-transaction tutorial. So a test that passes
// through it proves the page's call shape, not only that something was called.
//   signMessage(accountAddress: AccountAddress, message: string)          exactly two arguments
//   sendSponsoredTransaction(accountAddress: Base58 string, transaction: Transaction.Signable)   exactly two arguments, no schema;
//     an AccountAddress object is refused with the wallet's own "Site is not whitelisted" (the 2.12.2 bug found by the manual run)

export interface StrictWalletOptions {
  /** The wallet's accounts, as base58 strings. */
  accounts?: string[];
  mostRecent?: string | undefined;
  /** The selected chain's genesis hash, or undefined for a locked wallet. */
  chain?: string | undefined;
  /** The hex of an ed25519 key that signs messages (a key made for the test). */
  signerKeyHex?: string;
  reject?: 'sign' | 'send';
  hash?: string;
}

export interface StrictWallet {
  provider: ConcordiumProvider;
  calls: string[];
  /** What the last sendSponsoredTransaction received, after the shape checks. */
  received: { account: string; transaction: Transaction.Signable } | undefined;
  signed: { message: string }[];
}

const declined = (): Error => Object.assign(new Error('User rejected the request'), { code: 4001 });

export function strictWallet(options: StrictWalletOptions = {}): StrictWallet {
  const wallet: StrictWallet = { provider: undefined as never, calls: [], received: undefined, signed: [] };
  const signer =
    options.signerKeyHex === undefined ? undefined : buildBasicAccountSigner(options.signerKeyHex);
  const provider = {
    requestAccounts: () => {
      wallet.calls.push('requestAccounts');
      return Promise.resolve(options.accounts ?? []);
    },
    getMostRecentlySelectedAccount: () => Promise.resolve(options.mostRecent),
    getSelectedChain: () => Promise.resolve(options.chain),
    signMessage: (...args: unknown[]) => {
      wallet.calls.push('signMessage');
      if (args.length !== 2)
        throw new Error(`stub: signMessage takes (account, message), got ${args.length} arguments`);
      const [account, message] = args;
      if (typeof account === 'string')
        throw new Error('stub: the account must be an AccountAddress, not a string');
      if (!AccountAddress.instanceOf(account)) throw new Error('stub: the account is not an AccountAddress');
      if (typeof message !== 'string') throw new Error('stub: the message must be a string');
      if (options.reject === 'sign') return Promise.reject(declined());
      if (signer === undefined) throw new Error('stub: no signing key configured');
      wallet.signed.push({ message });
      return signMessage(account, message, signer);
    },
    sendSponsoredTransaction: (...args: unknown[]) => {
      wallet.calls.push('sendSponsoredTransaction');
      if (args.length !== 2)
        throw new Error(
          `stub: sendSponsoredTransaction takes (account, transaction), got ${args.length} arguments (no schema)`,
        );
      const [account, transaction] = args;
      // Concordium Wallet for Web 2.12.2 checks storedAllowlist[origin].includes(account) against Base58 STRINGS and does not
      // normalize this argument as signMessage does: an AccountAddress object is answered with "Site is not whitelisted"
      if (typeof account !== 'string')
        throw new Error(
          'Site is not whitelisted (stub of the wallet bug: sendSponsoredTransaction needs the account as a Base58 string, not an AccountAddress object)',
        );
      try {
        AccountAddress.fromBase58(account);
      } catch {
        throw new Error('stub: the account string is not a Base58 account address');
      }
      const t = transaction as Transaction.Signable | null;
      if (typeof t !== 'object' || t === null || !Transaction.isSignable(t))
        throw new Error('stub: the transaction is not a signable transaction');
      // raw JSON still has plain numbers in its header; a parsed signable transaction has the SDK's types there
      const header = t.header as unknown as Record<string, unknown>;
      if (typeof header['nonce'] === 'number' || typeof header['numSignatures'] === 'number')
        throw new Error('stub: raw JSON was passed, not the result of Transaction.signableFromJSON');
      if (t.version !== 1) throw new Error('stub: a sponsored transaction is version 1');
      if (Object.keys(t.signatures.sponsor ?? {}).length === 0)
        throw new Error('stub: the sponsor has not signed this transaction');
      wallet.received = { account, transaction: t };
      if (options.reject === 'send') return Promise.reject(declined());
      return Promise.resolve(options.hash ?? '1'.repeat(64));
    },
    on: () => provider,
    removeListener: () => provider,
  };
  wallet.provider = provider as unknown as ConcordiumProvider;
  return wallet;
}
