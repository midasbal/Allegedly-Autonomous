import { readFile, stat, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { GrpcWebChainReader, type ChainReader } from '@allegedly-autonomous/core';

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
  /** Builds the chain reader. Called only by commands that need to read the chain. */
  makeReader(env: Record<string, string | undefined>): ChainReader;
}

export function readerFromEnv(env: Record<string, string | undefined>): ChainReader {
  const baseUrl = env['AA_CONCORDIUM_GRPC_URL'];
  const port = env['AA_CONCORDIUM_GRPC_PORT'];
  return new GrpcWebChainReader({
    ...(baseUrl ? { baseUrl } : {}),
    ...(port ? { port: Number(port) } : {}),
  });
}

export function nodeContext(): CliContext {
  return {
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
        return (await rl.question(prompt)).trim().toLowerCase() === 'yes';
      } finally {
        rl.close();
      }
    },
    now: () => new Date(),
    makeReader: readerFromEnv,
  };
}
