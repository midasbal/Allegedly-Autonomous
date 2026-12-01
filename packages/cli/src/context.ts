import { readFile, stat, writeFile } from 'node:fs/promises';
import { GrpcWebChainReader, type ChainReader } from '@allegedly-autonomous/core';

/** Everything a command needs from the outside world. Real implementations are in nodeContext. */
export interface CliContext {
  env: Record<string, string | undefined>;
  stdout(text: string): void;
  stderr(text: string): void;
  /** Reads a regular file as UTF-8 text. Rejects a file larger than maxBytes before reading it. */
  readText(path: string, maxBytes: number): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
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
    writeText: (path, text) => writeFile(path, text, 'utf8'),
    makeReader: readerFromEnv,
  };
}
