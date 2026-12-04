// Prints the EVM address and the compressed public key of a key file, and nothing else. The key itself is never printed.
//   node --import tsx scripts/key-address.ts <key file>
import { readFileSync } from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
import { bytesToHex, compressPublicKey, hexToBytes } from '../src/index.js';

const path = process.argv[2];
if (path === undefined) throw new Error('give a key file');
const key = readFileSync(path, 'utf8').trim();
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('the file does not hold one 0x-prefixed 32-byte key');
const account = privateKeyToAccount(key as `0x${string}`);
console.log('address', account.address);
console.log('publicKey (compressed)', bytesToHex(compressPublicKey(hexToBytes(account.publicKey))));
