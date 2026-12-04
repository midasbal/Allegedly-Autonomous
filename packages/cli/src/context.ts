import { readFile, stat, writeFile } from 'node:fs/promises';
import { guardedText } from './printable.js';
import { createInterface } from 'node:readline/promises';
import {
  readerFromEnv as coreReaderFromEnv,
  type CardFetcher,
  type ChainReader,
  type ConfiguredNetworkName,
  type EvmCaller,
} from '@allegedly-autonomous/core';

/** Everything a command needs from the outside world. Real implementations are in nodeContext. */
export interface CliContext {
  env: Record<string, string | undefined>;
  stdout(text: string): void;
  stderr(text: string): void;
  /** Reads a regular file as UTF-8 text. Rejects a file larger than maxBytes before reading it. */
  readText(path: string, maxBytes: number): Promise<string>;
  /** Writes a file. With `exclusive`, it fails instead of replacing a file that already exists. */
  writeText(path: string, text: string, options?: { exclusive?: boolean }): Promise<void>;
  /**
   * Asks the person a yes or no question and returns true only for an explicit yes. It rejects when there is no
   * terminal to ask on. Absent in contexts that cannot ask, where a command that needs a yes refuses to go on.
   */
  confirm?(prompt: string): Promise<boolean>;
  /** The current time. Absent means the system clock. */
  now?(): Date;
  /** The HTTP client the audit asks a seller for receipts with. Absent means the global fetch. Only tests substitute it. */
  fetch?: typeof globalThis.fetch;
  /** How a card is fetched. Absent means the Node fetcher with all of its limits. Only tests substitute it. */
  fetchCard?: CardFetcher;
  /** Builds the EVM reader of the link check. Absent means one over HTTP JSON-RPC. Only tests substitute it. */
  makeEvm?(rpcUrl: string, finality: 'latest' | 'safe' | 'finalized'): EvmCaller;
  /**
   * Builds the chain reader. Called only by commands that need to read the chain. The network picks the default
   * endpoints when the environment names none (default: testnet).
   */
  makeReader(env: Record<string, string | undefined>, network?: ConfiguredNetworkName): ChainReader;
}

/** The reader the environment describes: its endpoints, plaintext opt-in, cross-check and deadline (see core). */
export function readerFromEnv(
  env: Record<string, string | undefined>,
  network?: ConfiguredNetworkName,
): ChainReader {
  return coreReaderFromEnv(env, network);
}

/**
 * The context a command gets: the same as `ctx`, except that stdout and stderr are the ONE output path of the CLI. Whatever a command
 * writes, to either stream, is guarded first (guardedText: control, escape, bidirectional, zero-width, variation-selector and tag
 * characters are replaced in text and written as JSON escapes in JSON), because the text of a command's output can quote a card, a
 * registry, a seller or an input. `run` hands every command this context, and nodeContext() is built on it, so there is no entry
 * point that writes raw. (Guarding twice does nothing more.)
 */
export function guardContext(ctx: CliContext): CliContext {
  return {
    ...ctx,
    stdout: (text) => ctx.stdout(guardedText(text)),
    stderr: (text) => ctx.stderr(guardedText(text)),
  };
}

export function nodeContext(): CliContext {
  return guardContext({
    env: process.env,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    readText: async (path, maxBytes) => {
      const info = await stat(path);
      if (!info.isFile()) throw new Error('not a regular file');
      if (info.size > maxBytes) throw new Error('file is too large');
      return readFile(path, 'utf8');
    },
    writeText: (path, text, options) =>
      writeFile(path, text, { encoding: 'utf8', flag: options?.exclusive ? 'wx' : 'w' }),
    confirm: async (prompt) => {
      if (!process.stdin.isTTY) throw new Error('there is no terminal to ask on');
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try {
        // the prompt is output too: it is the same guard
        return (await rl.question(guardedText(prompt))).trim().toLowerCase() === 'yes';
      } finally {
        rl.close();
      }
    },
    now: () => new Date(),
    makeReader: readerFromEnv,
  });
}
