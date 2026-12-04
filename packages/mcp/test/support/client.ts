// Test support: the SDK's own client, talking to a real server process over stdio.
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Scenario } from './scenarios.js';

const SERVER = fileURLToPath(new URL('./fixture-server.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));

export interface Reply {
  isError: boolean;
  /** The structured result. */
  structured: Record<string, unknown>;
  /** The text blocks: the structured result as JSON first, then the summary line. */
  texts: string[];
  summary: string;
}

export interface Session {
  client: Client;
  call(name: string, args: Record<string, unknown>): Promise<Reply>;
  close(): Promise<void>;
}

/** Starts the server as a child process (through tsx, with the repository as its working directory) and connects a client. */
export async function start(scenario: Scenario): Promise<Session> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', SERVER, JSON.stringify(scenario)],
    cwd: ROOT,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'mcp-test', version: '1' });
  await client.connect(transport);
  return {
    client,
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args });
      const content = (result['content'] ?? []) as { type: string; text?: string }[];
      const texts = content.filter((c) => c.type === 'text').map((c) => c.text ?? '');
      return {
        isError: result['isError'] === true,
        structured: (result['structuredContent'] ?? {}) as Record<string, unknown>,
        texts,
        summary: texts[texts.length - 1] ?? '',
      };
    },
    close: () => client.close(),
  };
}
