// Prints, for each EVM key file given, the address and the compressed public key. Both are public. The key is never printed.
//
//   tsx scripts/key-address.ts <key file>...
import { readFileSync } from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
import { bytesToHex, compressPublicKey, hexToBytes } from '@allegedly-autonomous/core';

for (const file of process.argv.slice(2)) {
  const text = readFileSync(file, 'utf8').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(text)) {
    console.log(`${file}: not an EVM key file`);
    continue;
  }
  const account = privateKeyToAccount(text as `0x${string}`);
  console.log(
    JSON.stringify({
      file,
      address: account.address,
      compressedPublicKey: bytesToHex(compressPublicKey(hexToBytes(account.publicKey))),
      uncompressedPublicKey: account.publicKey.slice(2),
    }),
  );
}
process.exit(0);
