import { readFile, stat } from 'node:fs/promises';
import { privateKeyToAccount } from 'viem/accounts';
import { recorderFromAccount, type Hex, type Recorder } from '@allegedly-autonomous/core';

const MAX_KEY_FILE_BYTES = 4096;

/**
 * Loads the recorder key from the file whose path is in AA_RECORDER_KEY_FILE. The key is held only inside the
 * returned signer. Errors say what is wrong with the file, never what is in it.
 */
export async function loadRecorder(env: Record<string, string | undefined>): Promise<Recorder> {
  const path = env['AA_RECORDER_KEY_FILE'];
  if (!path) throw new Error('set AA_RECORDER_KEY_FILE to the path of the recorder key file');
  let text: string;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_KEY_FILE_BYTES) throw new Error('unusable');
    text = (await readFile(path, 'utf8')).trim();
  } catch {
    throw new Error('the recorder key file cannot be read');
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(text)) {
    throw new Error('the recorder key file must hold one 0x-prefixed 32-byte hex key');
  }
  try {
    return recorderFromAccount(privateKeyToAccount(text as Hex));
  } catch {
    throw new Error('the recorder key file does not hold a valid secp256k1 key');
  }
}
