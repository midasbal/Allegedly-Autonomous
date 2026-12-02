import { readFile, stat } from 'node:fs/promises';
import { parseTrustedModules, type TrustedModules } from '@allegedly-autonomous/core';

/**
 * The module policy and trusted set from the environment. AA_MODULES is "refuse" (the default) or "record".
 * AA_TRUSTED_MODULES_FILE names a JSON file that replaces the built-in trusted set (see `allegedly modules --help`).
 */
export async function moduleSettings(env: Record<string, string | undefined>): Promise<{
  modules: 'refuse' | 'record';
  trustedModules?: TrustedModules;
}> {
  const modules = env['AA_MODULES'] ?? 'refuse';
  if (modules !== 'refuse' && modules !== 'record') throw new Error('AA_MODULES must be refuse or record');
  const file = env['AA_TRUSTED_MODULES_FILE'];
  if (file === undefined || file === '') return { modules };
  const info = await stat(file);
  if (!info.isFile() || info.size > 65_536)
    throw new Error('AA_TRUSTED_MODULES_FILE must be a regular file under 64 KiB');
  return { modules, trustedModules: parseTrustedModules(JSON.parse(await readFile(file, 'utf8'))) };
}
