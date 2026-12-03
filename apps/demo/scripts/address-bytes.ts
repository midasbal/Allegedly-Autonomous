// Read only, offline: the byte forms the SDK gives for an account address.
//
//   tsx scripts/address-bytes.ts <address>
import { AccountAddress } from '@concordium/web-sdk';

const a = AccountAddress.fromBase58(process.argv[2]!);
console.log(
  `decodedAddress: ${a.decodedAddress.length} bytes ${Buffer.from(a.decodedAddress).toString('hex')}`,
);
process.exit(0);
