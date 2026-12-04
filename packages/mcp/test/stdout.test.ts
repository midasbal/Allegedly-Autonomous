// M9: stdout carries protocol messages and nothing else. The server is driven with raw JSON-RPC (no SDK client), a call to each of the
// six tools is made, and every byte the process wrote to stdout is checked: each line is one JSON-RPC 2.0 message. A library on the
// import path (core, binding, the chain reader, the card fetcher, viem, the SDK) that wrote to stdout, with console.log or with
// process.stdout.write, would put a line here that is not a message, and a real client would fail on it.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { startRaw, type RawSession } from './support/raw.js';
import {
  PAYEE_NETWORK,
  SELLER_ADDRESS,
  SELLER_TOKEN,
  SELLER_KEY,
  loadAgentFixture,
  loadCaseNs,
  type Scenario,
} from './support/scenarios.js';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  buildAdvert,
} from '@allegedly-autonomous/core';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SERVER = fileURLToPath(new URL('./support/fixture-server.ts', import.meta.url));
const BIN = fileURLToPath(new URL('../dist/bin.js', import.meta.url));

/** Every line of stdout is a JSON-RPC 2.0 message, and the output ends with a newline: no partial line, no stray text. */
function expectOnlyProtocol(stdout: string): number {
  expect(stdout.length).toBeGreaterThan(0);
  expect(stdout.endsWith('\n')).toBe(true);
  const lines = stdout.split('\n').slice(0, -1);
  for (const line of lines) {
    let parsed: unknown;
    expect(() => (parsed = JSON.parse(line)), `not JSON: ${line.slice(0, 80)}`).not.toThrow();
    expect(parsed).toMatchObject({ jsonrpc: '2.0' });
    const keys = Object.keys(parsed as object);
    expect(
      keys.some((k) => k === 'result' || k === 'error' || k === 'method'),
      line.slice(0, 80),
    ).toBe(true);
  }
  return lines.length;
}

async function handshake(raw: RawSession): Promise<void> {
  raw.send({
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
  });
  await raw.response(1);
  raw.send({ method: 'notifications/initialized', params: {} });
}
const call = async (raw: RawSession, id: number, name: string, args: Record<string, unknown>) => {
  raw.send({ id, method: 'tools/call', params: { name, arguments: args } });
  return raw.response(id);
};

const accountable = loadCaseNs('accountable');
const advert = buildAdvert({
  policy: { id: 'p', version: '1', allowedNetworks: [PAYEE_NETWORK] },
  paymentNetwork: PAYEE_NETWORK,
  genesisHash: TESTNET_GENESIS_HASH,
  registry: TESTNET_REGISTRY,
  payee: { evm: { namespace: PAYEE_NETWORK, publicKey: SELLER_KEY, agentToken: SELLER_TOKEN } },
});

const driven = async (scenario: Scenario, calls: [string, Record<string, unknown>][]): Promise<number> => {
  const raw = startRaw(process.execPath, ['--import', 'tsx', SERVER, JSON.stringify(scenario)], ROOT);
  try {
    await handshake(raw);
    let id = 10;
    for (const [name, args] of calls) {
      const answer = await call(raw, id++, name, args);
      expect(answer['result'] ?? answer['error'], name).toBeDefined();
    }
    return expectOnlyProtocol(await raw.finish());
  } finally {
    raw.kill();
  }
};

describe('stdout carries only protocol messages', () => {
  it('resolve_payment, replay_receipt and key_status', async () => {
    const lines = await driven({ kind: 'recorded:accountable' }, [
      [
        'resolve_payment',
        {
          payment: accountable.paymentPayload,
          requirements: accountable.requirements,
          nowUnix: accountable.nowUnix,
        },
      ],
      ['replay_receipt', { receipt: { v: '2' } }],
      ['key_status', { publicKey: `02${'ab'.repeat(32)}` }],
    ]);
    // the initialize answer and three tool answers
    expect(lines).toBe(4);
  });

  it('check_payee', async () => {
    const lines = await driven({ kind: 'payee' }, [
      [
        'check_payee',
        {
          paymentRequired: {
            accepts: [
              {
                network: PAYEE_NETWORK,
                asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
                amount: '1',
                payTo: SELLER_ADDRESS,
              },
            ],
            extensions: { [ACCOUNTABILITY_EXTENSION_KEY]: advert },
          },
        },
      ],
    ]);
    expect(lines).toBe(2);
  });

  it('check_card', async () => {
    const lines = await driven({ kind: 'agent' }, [['check_card', { token: loadAgentFixture().token }]]);
    expect(lines).toBe(2);
  });

  it('verify_bundle, and an input that is refused', async () => {
    const lines = await driven({ kind: 'none' }, [
      ['verify_bundle', { bundle: { v: '1' } }],
      ['verify_bundle', { bundle: 'not an object' }],
      ['no_such_tool', {}],
    ]);
    expect(lines).toBe(4);
  });

  it('the built binary as well (it adds the real reader and the real card fetcher to the import path)', async () => {
    if (!existsSync(BIN)) throw new Error('packages/mcp/dist/bin.js is missing: run pnpm build first');
    const raw = startRaw(process.execPath, [BIN], ROOT);
    try {
      await handshake(raw);
      await call(raw, 10, 'verify_bundle', { bundle: { v: '1' } });
      await call(raw, 11, 'replay_receipt', { receipt: { v: '2' } });
      // a tool that builds the real reader (the node is never reached: the key is refused first)
      await call(raw, 12, 'key_status', { publicKey: 'not a key' });
      expect(expectOnlyProtocol(await raw.finish())).toBe(4);
      // the one diagnostic line goes to stderr, not to stdout
      expect(raw.stderr()).toContain('allegedly-mcp: ready');
    } finally {
      raw.kill();
    }
  });
});
