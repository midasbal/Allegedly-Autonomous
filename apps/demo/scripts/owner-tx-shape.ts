// Offline: builds one sponsored (version 1) contract update with throwaway keys and prints its JSON shape. Nothing is sent.
import { randomBytes } from 'node:crypto';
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

const sender = AccountAddress.fromBuffer(Uint8Array.from(randomBytes(32)).buffer);
const sponsor = AccountAddress.fromBuffer(Uint8Array.from(randomBytes(32)).buffer);
const built = Transaction.updateContract(
  {
    amount: CcdAmount.zero(),
    address: ContractAddress.create(12801n, 0n),
    receiveName: ReceiveName.fromString('CIS-8.registerExternalKey'),
    message: Parameter.fromHexString('0102'),
  },
  Energy.create(6000n),
)
  .addMetadata({ sender, nonce: SequenceNumber.create(5), expiry: TransactionExpiry.futureMinutes(10) })
  .addSponsor(sponsor, 1)
  .build();
const signed = await Transaction.sign(built, buildBasicAccountSigner(randomBytes(32).toString('hex')));
console.log(
  JSON.stringify(
    Transaction.toJSON(signed as never),
    (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
    1,
  ),
);
console.log('energy cost', Transaction.getEnergyCost(signed).value.toString());
process.exit(0);
