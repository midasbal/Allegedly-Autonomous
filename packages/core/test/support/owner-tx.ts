// Test support: signed version 1 contract updates, made offline by the real SDK with throwaway keys, for the owner sponsor.
import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  Energy,
  Parameter,
  ReceiveName,
  SequenceNumber,
  Transaction,
  TransactionExpiry,
  buildBasicAccountSigner,
} from '@concordium/web-sdk';
import { toJsonSafe, type TestAccount } from './ccd-tx.js';

export interface OwnerTxArgs {
  sender: TestAccount;
  sponsor: string;
  contract?: { index: string; subindex: string };
  receiveName?: string;
  parameterHex?: string;
  /** The execution energy the sender signs for. Default 3000. */
  energy?: number;
  amount?: bigint;
  nonce?: number;
  /** Seconds since the epoch. */
  expiry: number;
  /** Signs with this key instead of the sender's, to make a signature the account's keys do not hold. */
  signWith?: TestAccount;
}

/** The transaction as a client would post it: the SDK's own JSON of a version 1 transaction the sender signed. */
export async function buildOwnerTx(args: OwnerTxArgs): Promise<Record<string, unknown>> {
  const contract = args.contract ?? { index: '12801', subindex: '0' };
  const signable = Transaction.updateContract(
    {
      amount: CcdAmount.fromMicroCcd(args.amount ?? 0n),
      address: ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex)),
      receiveName: ReceiveName.fromString(args.receiveName ?? 'CIS-8.registerExternalKey'),
      message: Parameter.fromHexString(args.parameterHex ?? '0102'),
    },
    Energy.create(BigInt(args.energy ?? 3000)),
  )
    .addMetadata({
      sender: AccountAddress.fromBase58(args.sender.address),
      nonce: SequenceNumber.create(args.nonce ?? 1),
      expiry: TransactionExpiry.fromEpochSeconds(args.expiry),
    })
    .addSponsor(AccountAddress.fromBase58(args.sponsor))
    .build();
  const signed = await Transaction.sign(
    signable as never,
    buildBasicAccountSigner((args.signWith ?? args.sender).privateKeyHex),
  );
  return toJsonSafe(Transaction.toJSON(signed as never)) as Record<string, unknown>;
}

/** The parameter of CIS-8004.setMetadata, in the layout the registry reads: token id, key, value. */
export function setMetadataParameter(tokenHex: string, key: string, value: Uint8Array): string {
  const token = Buffer.from(tokenHex, 'hex');
  const keyBytes = Buffer.from(key, 'utf8');
  const u32 = (n: number): Buffer => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  return Buffer.concat([
    Buffer.from([token.length]),
    token,
    u32(keyBytes.length),
    keyBytes,
    u32(value.length),
    Buffer.from(value),
  ]).toString('hex');
}
