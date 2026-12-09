import { readFile, stat } from 'node:fs/promises';
import { privateKeyToAccount } from 'viem/accounts';
import { recorderFromAccount, type Hex, type Recorder } from '@allegedly-autonomous/core';

const MAX_KEY_FILE_BYTES = 4096;
const KEY = /^0x[0-9a-fA-F]{64}$/;

/**
 * Loads the recorder key, from the environment variable AA_RECORDER_KEY (the key itself: for a host that keeps secrets as
 * environment variables) or from the file whose path is in AA_RECORDER_KEY_FILE (for a machine with key files). Exactly one of
 * the two. The key is held only inside the returned signer. Errors say what is wrong, never what is in it: a bad value is
 * described by its length class at most, and never echoed.
 */
export async function loadRecorder(env: Record<string, string | undefined>): Promise<Recorder> {
  const value = env['AA_RECORDER_KEY'];
  const path = env['AA_RECORDER_KEY_FILE'];
  if (value && path) throw new Error('set only one of AA_RECORDER_KEY and AA_RECORDER_KEY_FILE');
  let text: string;
  if (value) {
    text = value.trim();
    if (!KEY.test(text)) throw new Error('AA_RECORDER_KEY must hold one 0x-prefixed 32-byte hex key');
  } else {
    if (!path)
      throw new Error('set AA_RECORDER_KEY (the key) or AA_RECORDER_KEY_FILE (the path of a key file)');
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size > MAX_KEY_FILE_BYTES) throw new Error('unusable');
      text = (await readFile(path, 'utf8')).trim();
    } catch {
      throw new Error('the recorder key file cannot be read');
    }
    if (!KEY.test(text)) {
      throw new Error('the recorder key file must hold one 0x-prefixed 32-byte hex key');
    }
  }
  try {
    return recorderFromAccount(privateKeyToAccount(text as Hex));
  } catch {
    throw new Error('the recorder key does not hold a valid secp256k1 key');
  }
}
