// The built binary, as an MCP client launches it: `node dist/bin.js` over stdio. It needs `pnpm build` first (pnpm typecheck builds).
// Only calls that need no chain are made here, so no node is contacted.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIMITS } from '../src/limits.js';

const BIN = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const VECTORS = resolve(
  fileURLToPath(new URL('../../..', import.meta.url)),
  'spec/vectors/bundle-v1.vectors.json',
);

describe('the built allegedly-mcp binary', () => {
  let client: Client;
  beforeAll(async () => {
    if (!existsSync(BIN)) throw new Error('packages/mcp/dist/bin.js is missing: run pnpm build first');
    client = new Client({ name: 'bin-test', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [BIN],
        stderr: 'pipe',
        env: { PATH: process.env['PATH'] ?? '' },
      }),
    );
  });
  afterAll(() => client.close());

  it('lists the six tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'check_card',
      'check_payee',
      'key_status',
      'replay_receipt',
      'resolve_payment',
      'verify_bundle',
    ]);
  });

  it('verifies a bundle offline without a chain', async () => {
    const doc = JSON.parse(readFileSync(VECTORS, 'utf8')) as { vectors: { name: string; bundle: unknown }[] };
    const valid = doc.vectors.find((v) => v.name === 'valid')!;
    const result = await client.callTool({ name: 'verify_bundle', arguments: { bundle: valid.bundle } });
    expect(result['isError']).toBeUndefined();
    expect((result['structuredContent'] as { ok: boolean }).ok).toBe(true);
  });

  it('answers a refused input as a tool error, and keeps serving', async () => {
    const bad = await client.callTool({ name: 'replay_receipt', arguments: { receipt: { v: '2' } } });
    expect(bad['isError']).toBe(true);
    const next = await client.callTool({ name: 'verify_bundle', arguments: { bundle: { v: '1' } } });
    expect((next['structuredContent'] as { ok: boolean }).ok).toBe(false);
  });

  it('ends the process when a message is above the transport limit, so the client sees the connection close', async () => {
    const own = new Client({ name: 'bin-test-2', version: '1' });
    await own.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [BIN],
        stderr: 'pipe',
        env: { PATH: process.env['PATH'] ?? '' },
      }),
    );
    const huge = 'x'.repeat(LIMITS.messageBytes + 1024);
    await expect(
      own.callTool({ name: 'replay_receipt', arguments: { receipt: { huge } } }),
    ).rejects.toBeDefined();
    await own.close().catch(() => undefined);
  });
});
