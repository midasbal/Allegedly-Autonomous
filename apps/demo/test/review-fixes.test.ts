// Regression tests for problems an independent review found in the demo seller and agent.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generatePrivateKey } from 'viem/accounts';
import { RECEIPT_HEADER } from '@allegedly-autonomous/gate';
import { loadRecordedCase } from '../../../packages/core/test/support/fixtures.js';
import { runAgent } from '../src/agent.js';
import { clientKey, openCursor, sealCursor } from '../src/seller.js';
import { paymentHeaderFor, startSeller, type TestSeller } from './support.js';

const revoked = loadRecordedCase('key-revoked');
const sellers: TestSeller[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (sellers.length > 0) await sellers.pop()!.cleanup();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const start = async (...args: Parameters<typeof startSeller>) => {
  const s = await startSeller(...args);
  sellers.push(s);
  return s;
};
const keyFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-review-'));
  dirs.push(dir);
  const path = join(dir, 'payer.key');
  writeFileSync(path, `${generatePrivateKey()}\n`, { mode: 0o600 });
  return path;
};

describe('clientKey', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['2001:DB8:1:2::1', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['2001:0db8:0001:0002:0000:0000:0000:0001', '2001:db8:1:2::/64'],
  ])('%s is throttled as %s', (address, key) => {
    expect(clientKey(address)).toBe(key);
  });

  it('gives every address in one /64 the same allowance, so rotating addresses buys nothing', async () => {
    let address = '2001:db8:aaaa:1::1';
    const s = await start(revoked, {
      gate: { limits: { client: { capacity: 1, refillPerSecond: 0.001, maxKeys: 10 } } },
      seller: { remoteAddress: () => address },
    });
    const header = await paymentHeaderFor(s.app, revoked);
    const call = () => s.app.request('/api/ping', { headers: { 'PAYMENT-SIGNATURE': header } });
    expect((await call()).status).toBe(402);
    address = '2001:db8:aaaa:1:dead:beef:1234:5678';
    expect((await call()).status).toBe(429);
    address = '2001:db8:aaaa:2::1'; // a different /64 is a different client
    expect((await call()).status).toBe(402);
  });
});

describe('receipt paging cursors', () => {
  const key = randomBytes(32);
  const id = 'ab'.repeat(32);

  it('round-trips an id, and looks nothing like one', () => {
    const cursor = sealCursor(key, id);
    expect(cursor).not.toContain(id);
    expect(openCursor(key, cursor)).toBe(id);
    expect(sealCursor(key, id)).not.toBe(cursor); // a fresh nonce each time
  });

  it.each([
    ['a receipt id', id],
    ['an empty string', ''],
    ['random text', 'not-a-cursor'],
    ['a very long string', 'A'.repeat(10_000)],
  ])('rejects %s', (_label, value) => {
    expect(openCursor(key, value)).toBeNull();
  });

  it('rejects a cursor that was altered, or made with another key', () => {
    const cursor = sealCursor(key, id);
    const flipped = Buffer.from(cursor, 'base64url');
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 1;
    expect(openCursor(key, flipped.toString('base64url'))).toBeNull();
    expect(openCursor(randomBytes(32), cursor)).toBeNull();
  });
});

describe('logs keep receipt ids private', () => {
  it('logs the path of a receipt fetch as a pattern, and the receipt id header only as a prefix', async () => {
    const s = await start(revoked);
    const response = await s.app.request('/api/ping', {
      headers: { 'PAYMENT-SIGNATURE': await paymentHeaderFor(s.app, revoked) },
    });
    const id = response.headers.get(RECEIPT_HEADER)!;
    await s.app.request(`/receipts/${id}`);
    const text = s.logs.join('\n');
    expect(text).not.toContain(id);
    expect(text).toContain('"path":"/receipts/:id"');
    expect(text).toContain(id.slice(0, 16));
    // the gate's own events are logged by the test harness's gate, with the same rule
    expect(JSON.stringify(s.gateHarness.events)).not.toContain(id);
  });
});

describe('the agent', () => {
  const challenge = (asset: string, amount = '1000'): Response => {
    // SYNTHETIC: a hand-made 402, since the real seller only ever offers USDC. It tests the agent's own refusal.
    const required = {
      x402Version: 2,
      error: 'Payment required',
      resource: { url: 'http://seller.test/x' },
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:84532',
          asset,
          amount,
          payTo: '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f',
          maxTimeoutSeconds: 60,
          extra: { name: 'Token', version: '1' },
        },
      ],
    };
    return new Response('{}', {
      status: 402,
      headers: { 'payment-required': Buffer.from(JSON.stringify(required)).toString('base64') },
    });
  };

  it('does not pay in any asset but USDC, whatever the amount says', async () => {
    let calls = 0;
    await expect(
      runAgent({
        url: 'http://seller.test/x',
        keyFile: keyFile(),
        fetch: async () => (calls++, challenge('0x0000000000000000000000000000000000000001')),
      }),
    ).rejects.toThrow();
    expect(calls).toBe(1); // it never sent a payment
  });

  it('does not pay an amount that is not a plain integer', async () => {
    let calls = 0;
    await expect(
      runAgent({
        url: 'http://seller.test/x',
        keyFile: keyFile(),
        fetch: async () => (calls++, challenge('0x036CbD53842c5426634e7929541eC2318f3dCF7e', '1e3')),
      }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('stops reading a response that never ends, and cancels it', async () => {
    let cancelled = false;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 65_536;
        controller.enqueue(new Uint8Array(65_536));
      },
      cancel() {
        cancelled = true;
      },
    });
    const outcome = await runAgent({
      url: 'http://seller.test/x',
      keyFile: keyFile(),
      fetch: async () => new Response(body, { status: 200 }),
    });
    expect(outcome.body).toEqual({ error: 'response_too_large' });
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(8 * 1_048_576);
  });
});
