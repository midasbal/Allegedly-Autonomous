// Test support for the native Concordium rail. Builds a sponsored V1 transaction OFFLINE with throwaway keys and signs it as the
// sender the way @x402/concordium's client scheme does (Transaction.sign, then Transaction.toJSON, then the same bigint to
// number conversion). Nothing here touches a node. The account keys a verifier is given are the throwaway public keys.
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  AccountAddress,
  Cbor,
  CborAccountAddress,
  CcdAmount,
  SequenceNumber,
  TokenAmount,
  TokenId,
  TokenOperationType,
  TransactionExpiry,
  buildBasicAccountSigner,
} from '@concordium/web-sdk';
import { Transaction } from '@concordium/web-sdk/transactions';
import type { AccountKeysRecord } from '../../src/chain/reader.js';
import { bytesToHex } from '../../src/bytes.js';

/** The same conversion the x402 client scheme applies before it puts the transaction in the payload. */
export function toJsonSafe(value: unknown): unknown {
  if (typeof value === 'bigint')
    return value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)
      ? value.toString()
      : Number(value);
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJsonSafe(v)]));
  return value;
}

export interface TestAccount {
  address: string;
  privateKeyHex: string;
  keys: AccountKeysRecord;
}

/** A throwaway account: a random address, and one credential with one ed25519 key, whose public half the keys record holds. */
export function throwawayAccount(): TestAccount {
  const privateKey = randomBytes(32);
  const address = AccountAddress.fromBuffer(Uint8Array.from(randomBytes(32)).buffer).address;
  return {
    address,
    privateKeyHex: privateKey.toString('hex'),
    keys: {
      accountAddress: address,
      threshold: 1,
      credentials: {
        '0': {
          threshold: 1,
          keys: { '0': { schemeId: 'Ed25519', verifyKey: bytesToHex(ed25519.getPublicKey(privateKey)) } },
        },
      },
    },
  };
}

export interface BuiltTx {
  /** What goes at PaymentPayload.payload.signedTransaction. */
  signedTransaction: Record<string, unknown>;
}

export async function buildSponsoredTx(args: {
  sender: TestAccount;
  sponsor: string;
  payTo: string;
  amount: bigint;
  /** Default CCD. A token id makes it a protocol-level token transfer, written with `decimals` (default 6). */
  tokenId?: string;
  decimals?: number;
  nonce?: number;
  expiry: number;
  /** Signs with this key instead of the sender's, to make a signature the account's keys do not hold. */
  signWith?: TestAccount;
}): Promise<BuiltTx> {
  const to = AccountAddress.fromBase58(args.payTo);
  const meta = {
    sender: AccountAddress.fromBase58(args.sender.address),
    nonce: SequenceNumber.create(args.nonce ?? 1),
    expiry: TransactionExpiry.fromEpochSeconds(args.expiry),
  };
  const sponsor = AccountAddress.fromBase58(args.sponsor);
  const signable =
    args.tokenId === undefined
      ? Transaction.transfer({ toAddress: to, amount: CcdAmount.fromMicroCcd(args.amount) })
          .addMetadata(meta)
          .addSponsor(sponsor)
          .build()
      : Transaction.tokenUpdate({
          tokenId: TokenId.fromString(args.tokenId),
          operations: Cbor.encode([
            {
              [TokenOperationType.Transfer]: {
                amount: TokenAmount.create(args.amount, args.decimals ?? 6),
                recipient: CborAccountAddress.fromAccountAddress(to),
                memo: undefined,
              },
            },
          ]),
        })
          .addMetadata(meta)
          .addSponsor(sponsor)
          .build();
  // the two payload types have two signable types that the SDK's typings do not unify: the call is the same for both
  const signed = await Transaction.sign(
    signable as never,
    buildBasicAccountSigner((args.signWith ?? args.sender).privateKeyHex),
  );
  return { signedTransaction: toJsonSafe(Transaction.toJSON(signed as never)) as Record<string, unknown> };
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
