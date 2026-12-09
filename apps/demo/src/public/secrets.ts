import { readCcdKeyFile, readKeyFile, readTokenFile } from '../key-file.js';
import type { Hex } from '@allegedly-autonomous/core';

// Secrets for the public service come from environment variables (a host such as Railway keeps secrets as variables), and
// each also has its file form for a machine with key files (the form every other entry point uses).
//
// Rules, all of them tested (apps/demo/test/public-secrets.test.ts):
//   - for each secret exactly one of the value variable and the file variable is set; both, or neither, stops the start;
//   - a value that is malformed stops the start with an error that names the variable and what shape it needs, and never
//     contains the value, not even a prefix of it;
//   - the value variables are removed from the process environment once read, so nothing that later reads the environment
//     (a log line of the configuration, a child process, a crash report) can find them.

const EVM_KEY = /^0x[0-9a-fA-F]{64}$/;
const CCD_KEY = /^[0-9a-f]{64}$/;
const TOKEN = /^[\x21-\x7e]{16,256}$/;

export type SecretEnv = Record<string, string | undefined>;

interface Names {
  /** The variable that holds the secret itself. */
  value: string;
  /** The variable that holds the path of a file that holds it. */
  file: string;
  /** What the secret is, for the error text ("facilitator key"). */
  label: string;
}

/** Which of the two variables is set, or why neither may be used. Never reads the value into an error. */
function chosen(env: SecretEnv, names: Names): 'value' | 'file' {
  const value = env[names.value];
  const file = env[names.file];
  const hasValue = value !== undefined && value !== '';
  const hasFile = file !== undefined && file !== '';
  if (hasValue && hasFile) throw new Error(`set only one of ${names.value} and ${names.file}`);
  if (!hasValue && !hasFile)
    throw new Error(
      `set ${names.value} (the ${names.label}) or ${names.file} (the path of a file that holds it)`,
    );
  return hasValue ? 'value' : 'file';
}

/** An EVM private key: 0x and 64 hex characters. */
export async function loadEvmKey(env: SecretEnv, names: Names): Promise<Hex> {
  if (chosen(env, names) === 'file') return readKeyFile(env[names.file]!, names.label);
  const text = env[names.value]!.trim();
  if (!EVM_KEY.test(text)) throw new Error(`${names.value} must hold one 0x-prefixed 32-byte hex key`);
  return text as Hex;
}

/** A Concordium account signing key: 64 hex characters, no prefix. */
export async function loadCcdKey(env: SecretEnv, names: Names): Promise<string> {
  if (chosen(env, names) === 'file') return readCcdKeyFile(env[names.file]!, names.label);
  const text = env[names.value]!.trim();
  if (!CCD_KEY.test(text)) throw new Error(`${names.value} must hold one key of 64 lowercase hex characters`);
  return text;
}

/** A shared secret or bearer token: 16 to 256 printable characters. */
export async function loadToken(env: SecretEnv, names: Names): Promise<string> {
  if (chosen(env, names) === 'file') return readTokenFile(env[names.file]!, names.label);
  const text = env[names.value]!.trim();
  if (!TOKEN.test(text))
    throw new Error(`${names.value} must hold 16 to 256 printable characters, no spaces`);
  return text;
}

/** Removes the value variables from the environment object, so the secrets exist only in the objects that need them. */
export function scrubSecrets(env: SecretEnv, names: readonly string[]): void {
  for (const name of names) delete env[name];
}
