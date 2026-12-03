import { readFile, stat } from 'node:fs/promises';
import type { Hex } from '@allegedly-autonomous/core';

const MAX_KEY_FILE_BYTES = 4096;

/**
 * Reads one 0x-prefixed 32-byte hex key from a file. Errors say what is wrong with the file, never what is in it.
 * `label` names the key in the error ("payer", "facilitator").
 */
export async function readKeyFile(path: string, label: string): Promise<Hex> {
  let text: string;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_KEY_FILE_BYTES) throw new Error('unusable');
    text = (await readFile(path, 'utf8')).trim();
  } catch {
    throw new Error(`the ${label} key file cannot be read`);
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(text)) {
    throw new Error(`the ${label} key file must hold one 0x-prefixed 32-byte hex key`);
  }
  return text as Hex;
}

/**
 * Reads one Concordium account signing key: 64 hex characters (an Ed25519 seed), no prefix. Errors say what is wrong with the
 * file, never what is in it.
 */
export async function readCcdKeyFile(path: string, label: string): Promise<string> {
  let text: string;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_KEY_FILE_BYTES) throw new Error('unusable');
    text = (await readFile(path, 'utf8')).trim();
  } catch {
    throw new Error(`the ${label} key file cannot be read`);
  }
  if (!/^[0-9a-f]{64}$/.test(text))
    throw new Error(`the ${label} key file must hold one key of 64 hex characters`);
  return text;
}

/** Reads a small secret text file (a bearer token). The same rule applies: errors never include the content. */
export async function readTokenFile(path: string, label: string): Promise<string> {
  let text: string;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_KEY_FILE_BYTES) throw new Error('unusable');
    text = (await readFile(path, 'utf8')).trim();
  } catch {
    throw new Error(`the ${label} file cannot be read`);
  }
  if (text.length < 16 || text.length > 256 || !/^[\x21-\x7e]+$/.test(text)) {
    throw new Error(`the ${label} file must hold one token of 16 to 256 printable characters`);
  }
  return text;
}
