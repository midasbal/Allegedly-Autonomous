// Test support for the demo. Nothing here is product code. The chain responses are RECORDED from the live Concordium
// testnet (packages/core/test/fixtures). The facilitator's /supported response is RECORDED from x402.org
// (test/fixtures/facilitator-supported.json). The test facilitator below only serves that recorded document, and counts
// any call to /verify or /settle so a test can prove a refusal never reached it.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hono } from 'hono';
import type { ChainReader } from '@allegedly-autonomous/core';
import { AccountabilityGate, type GateOptions } from '@allegedly-autonomous/gate';
import type { RecordedCase } from '../../../packages/core/test/support/fixtures.js';
import { RecordedChainReader } from '../../../packages/core/test/support/recorded-reader.js';
import { harness, type Harness } from '../../../packages/gate/test/support.js';
import { createSeller, type SellerOptions } from '../src/seller.js';
import { silentLogger, type Logger } from '../src/log.js';

const here = dirname(fileURLToPath(import.meta.url));
const supported = JSON.parse(readFileSync(resolve(here, 'fixtures/facilitator-supported.json'), 'utf8')) as {
  response: unknown;
};

export interface TestFacilitator {
  url: string;
  /** How many requests reached anything other than /supported. */
  unexpected: string[];
  close(): Promise<void>;
}

/** A port that is free right now, for a test that wants the seller to start before its facilitator. */
export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
}

/**
 * Serves the recorded /supported document. `failFirst` makes the first N requests for it fail with a 500, as a
 * facilitator that is still starting would. `supportedRequests` counts every request for it.
 */
export async function startFacilitator(
  options: { port?: number; failFirst?: number } = {},
): Promise<TestFacilitator & { supportedRequests(): number }> {
  const unexpected: string[] = [];
  let supportedRequests = 0;
  const server: Server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/supported') {
      supportedRequests += 1;
      if (supportedRequests <= (options.failFirst ?? 0)) {
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end('{"error":"still starting"}');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(supported.response));
      return;
    }
    unexpected.push(`${request.method} ${request.url}`);
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end('{"error":"this test facilitator only serves the recorded /supported document"}');
  });
  await new Promise<void>((done) => server.listen(options.port ?? 0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    unexpected,
    supportedRequests: () => supportedRequests,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

export interface TestSeller {
  app: Hono;
  gateHarness: Harness;
  facilitator: TestFacilitator;
  logs: string[];
  /** How many receipts the gate has stored so far. */
  gateHealth(): Promise<{ receipts: number }>;
  cleanup(): Promise<void>;
}

export async function startSeller(
  c: RecordedCase,
  options: {
    reader?: ChainReader;
    gate?: Partial<Omit<GateOptions, 'store' | 'recorder'>>;
    seller?: Partial<SellerOptions>;
    clock?: { now: number };
  } = {},
): Promise<TestSeller> {
  const facilitator = await startFacilitator();
  const clock = options.clock ?? { now: c.nowUnix * 1000 };
  const gateHarness = await harness(c, {
    reader: options.reader ?? new RecordedChainReader(c.calls),
    now: () => clock.now,
    ...options.gate,
  });
  const logs: string[] = [];
  const log: Logger = (level, msg, fields) => void logs.push(JSON.stringify({ level, msg, ...fields }));
  const app = createSeller({
    // The gate test harness imports the gate from its source, the app from its built types: same class, two paths.
    gate: gateHarness.gate as unknown as AccountabilityGate,
    store: gateHarness.store,
    payTo: c.requirements.payTo,
    facilitatorUrl: facilitator.url,
    corsOrigins: [],
    trustProxyHops: 0,
    log: options.seller?.log ?? log,
    now: () => clock.now,
    // 0.01 USDC, the amount of every recorded payment
    paidRoutes: { 'GET /api/ping': { price: '$0.01', description: 'test route' } },
    ...options.seller,
  });
  await untilReady(app);
  return {
    app,
    gateHarness,
    facilitator,
    logs,
    gateHealth: async () => ({ receipts: (await gateHarness.store.list({ limit: 100 })).length }),
    cleanup: async () => {
      await facilitator.close();
      await gateHarness.cleanup();
    },
  };
}

/** The seller reads its facilitator's supported list in the background, so a test waits for that before it starts. */
export async function untilReady(app: Hono, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const health = (await (await app.request('/health')).json()) as { facilitatorReady?: boolean };
    if (health.facilitatorReady === true) return;
    if (Date.now() > deadline) throw new Error('the seller did not become ready');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The payment header a client would send: the recorded signed authorization, aimed at what the seller really asks for. */
export async function paymentHeaderFor(app: Hono, c: RecordedCase): Promise<string> {
  const challenge = await app.request('/api/ping');
  const required = JSON.parse(
    Buffer.from(challenge.headers.get('payment-required') ?? '', 'base64').toString('utf8'),
  ) as {
    accepts: unknown[];
    resource: unknown;
  };
  const payload = (c.paymentPayload as { payload: unknown }).payload;
  return Buffer.from(
    JSON.stringify({ x402Version: 2, resource: required.resource, accepted: required.accepts[0], payload }),
  ).toString('base64');
}

export const quiet = silentLogger;
