import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEvmCaller } from '../src/link-evm.js';

// createEvmCaller against a JSON-RPC server on the loopback address that records what it was asked. Nothing leaves the machine.
const BLOCK_HASH = `0x${'11'.repeat(32)}`;
interface Seen {
  method: string;
  params: unknown[];
}
const seen: Seen[] = [];
let blockHashOnServer: string | null = BLOCK_HASH;
let failCalls = false;
let server: Server;
let url: string;

const block = (hash: string | null) => ({
  number: '0x10',
  hash,
  parentHash: `0x${'00'.repeat(32)}`,
  timestamp: '0x65',
  nonce: '0x0000000000000000',
  difficulty: '0x0',
  totalDifficulty: '0x0',
  gasLimit: '0x1',
  gasUsed: '0x0',
  miner: `0x${'00'.repeat(20)}`,
  extraData: '0x',
  baseFeePerGas: '0x1',
  logsBloom: `0x${'00'.repeat(256)}`,
  mixHash: `0x${'00'.repeat(32)}`,
  receiptsRoot: `0x${'00'.repeat(32)}`,
  sha3Uncles: `0x${'00'.repeat(32)}`,
  size: '0x1',
  stateRoot: `0x${'00'.repeat(32)}`,
  transactions: [],
  transactionsRoot: `0x${'00'.repeat(32)}`,
  uncles: [],
});

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => void (body += chunk.toString('utf8')));
    request.on('end', () => {
      const message = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      seen.push({ method: message.method, params: message.params });
      const reply = (result: unknown) =>
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      if (message.method === 'eth_chainId') return reply('0x14a34');
      if (message.method === 'eth_getBlockByNumber') return reply(block(blockHashOnServer));
      if (message.method === 'eth_call') {
        if (failCalls)
          return response.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              error: { code: -32000, message: 'block is not canonical' },
            }),
          );
        return reply(`0x${'00'.repeat(31)}01`);
      }
      return response.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: 'no such method' },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('createEvmCaller', () => {
  it('pins the FINALIZED block by default, and returns its number and hash', async () => {
    seen.length = 0;
    const pinned = await createEvmCaller(url).pinnedBlock();
    expect(pinned).toEqual({ number: '16', hash: BLOCK_HASH });
    const asked = seen.find((s) => s.method === 'eth_getBlockByNumber')!;
    expect(asked.params[0]).toBe('finalized');
  });

  it('asks for another tag only when told to', async () => {
    seen.length = 0;
    await createEvmCaller(url, 'safe').pinnedBlock();
    await createEvmCaller(url, 'latest').pinnedBlock();
    expect(seen.filter((s) => s.method === 'eth_getBlockByNumber').map((s) => s.params[0])).toEqual([
      'safe',
      'latest',
    ]);
  });

  it('refuses a block that has no hash', async () => {
    blockHashOnServer = null;
    try {
      await expect(createEvmCaller(url).pinnedBlock()).rejects.toThrow(/no hash/);
    } finally {
      blockHashOnServer = BLOCK_HASH;
    }
  });

  it('makes every eth_call by block HASH with requireCanonical, and names no block number or tag', async () => {
    seen.length = 0;
    const caller = createEvmCaller(url);
    const out = await caller.call({ to: `0x${'22'.repeat(20)}`, data: '0xdeadbeef', blockHash: BLOCK_HASH });
    expect(out).toBe(`0x${'00'.repeat(31)}01`);
    const asked = seen.find((s) => s.method === 'eth_call')!;
    expect(asked.params).toHaveLength(2);
    expect(asked.params[1]).toEqual({ blockHash: BLOCK_HASH, requireCanonical: true });
    expect(asked.params[0]).toEqual({ to: `0x${'22'.repeat(20)}`, data: '0xdeadbeef' });
  });

  it('refuses a call whose block is not a 32-byte hash, before any request is made', async () => {
    seen.length = 0;
    for (const blockHash of ['', '0x10', 'latest', `0x${'zz'.repeat(32)}`, BLOCK_HASH.slice(0, -2)])
      await expect(
        createEvmCaller(url).call({ to: `0x${'22'.repeat(20)}`, data: '0x', blockHash }),
      ).rejects.toThrow(/hash of the block/);
    expect(seen.filter((s) => s.method === 'eth_call')).toEqual([]);
  });

  it('rejects when the node refuses the block (it is not on its canonical chain)', async () => {
    failCalls = true;
    try {
      await expect(
        createEvmCaller(url).call({ to: `0x${'22'.repeat(20)}`, data: '0x', blockHash: BLOCK_HASH }),
      ).rejects.toBeDefined();
    } finally {
      failCalls = false;
    }
  });
});
