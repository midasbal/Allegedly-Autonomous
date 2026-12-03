import type { CliContext } from './context.js';

/** Exit codes. A refusal is not an error: scripts can branch on it. */
export const EXIT = {
  ok: 0,
  /** The payment was refused, or a replay failed a check. */
  refused: 1,
  /** Bad usage or unreadable input. */
  usage: 2,
} as const;

/** Input size limits. Files above these sizes are rejected before they are read. */
export const LIMITS = {
  /** A payment, requirements or policy file. */
  inputBytes: 1_048_576,
  /** A receipt file. */
  receiptBytes: 4_194_304,
  /** A key file holds one 66-character key. */
  keyFileBytes: 4_096,
  /** A binding request or proof file. */
  bindingFileBytes: 16_384,
  /** A receipt log, an anchors file or an agent log. */
  logBytes: 67_108_864,
  /** A dispute bundle. */
  bundleBytes: 33_554_432,
} as const;

export class UsageError extends Error {}

export interface Command {
  name: string;
  summary: string;
  usage: string;
  run(args: string[], ctx: CliContext): Promise<number>;
}

/** Reads a file under a size limit, turning any failure into a usage error that names the file. */
export async function readLimited(
  ctx: CliContext,
  path: string,
  what: string,
  maxBytes: number,
): Promise<string> {
  try {
    return await ctx.readText(path, maxBytes);
  } catch {
    throw new UsageError(
      `cannot read ${what} at ${path} (it must be a regular file of at most ${maxBytes} bytes)`,
    );
  }
}

export async function readJson(
  ctx: CliContext,
  path: string,
  what: string,
  maxBytes: number,
): Promise<unknown> {
  const text = await readLimited(ctx, path, what, maxBytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageError(`${what} at ${path} is not valid JSON`);
  }
}
