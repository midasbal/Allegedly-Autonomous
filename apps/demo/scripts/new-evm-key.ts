// Makes a new EVM key for the demo agent and writes it to a key file, in a directory that only its owner can read.
// The key is never printed or logged: only the file path and the address, which is public, are.
//
//   tsx scripts/new-evm-key.ts <key file path>
//
// The directory is created with mode 700 if it does not exist, and the file with mode 600. The file is created exclusively,
// so an existing key is never overwritten.
import { chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const path = process.argv[2];
if (!path) throw new Error('usage: new-evm-key.ts <key file path>');
const dir = dirname(path);
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);
const key = generatePrivateKey();
writeFileSync(path, `${key}\n`, { flag: 'wx', mode: 0o600 });
chmodSync(path, 0o600);
const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8);
console.log(
  JSON.stringify({
    keyFile: path,
    address: privateKeyToAccount(key).address,
    directoryMode: mode(dir),
    fileMode: mode(path),
  }),
);
