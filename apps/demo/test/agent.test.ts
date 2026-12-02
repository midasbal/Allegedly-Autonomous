import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generatePrivateKey } from 'viem/accounts';
import { RECEIPT_HEADER } from '@allegedly-autonomous/gate';
import { loadRecordedCase } from '../../../packages/core/test/support/fixtures.js';
import { RecordedChainReader } from '../../../packages/core/test/support/recorded-reader.js';
import { runAgent } from '../src/agent.js';
import { startSeller, type TestSeller } from './support.js';

const base = loadRecordedCase('accountable');
const sellers: TestSeller[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (sellers.length > 0) await sellers.pop()!.cleanup();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const keyFile = (content: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-agent-test-'));
  dirs.push(dir);
  const path = join(dir, 'payer.key');
  writeFileSync(path, content, { mode: 0o600 });
  return path;
};
const through =
  (s: TestSeller): typeof fetch =>
  async (input, init) =>
    s.app.request(new Request(input, init));

describe('the paying agent', () => {
  it('pays when asked and reports the refusal and the receipt id when the seller refuses', async () => {
    // A fresh throwaway key is not bound to any agent, so the seller refuses it. The reader has no recorded
    // responses, which makes the seller's answer a chain_read_failed refusal.
    const s = await startSeller(base, { reader: new RecordedChainReader([]), clock: { now: Date.now() } });
    sellers.push(s);
    const outcome = await runAgent({
      url: 'http://seller.test/api/ping',
      keyFile: keyFile(`${generatePrivateKey()}\n`),
      fetch: through(s),
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.status).toBe(402);
    expect(outcome.receiptId).toMatch(/^[0-9a-f]{64}$/);
    expect(outcome.settlement).toBeNull();
    const stored = await (await s.app.request(`/receipts/${outcome.receiptId}`)).json();
    expect(stored.body.verdict).toMatchObject({ decision: 'refuse', reason: 'chain_read_failed' });
    expect(s.facilitator.unexpected).toEqual([]);
  });

  it('does not pay more than its limit: it never signs, and the seller never sees a payment', async () => {
    const s = await startSeller(base, {
      seller: { paidRoutes: { 'GET /api/ping': { price: '$1.00', description: 'too dear' } } },
    });
    sellers.push(s);
    await expect(
      runAgent({
        url: 'http://seller.test/api/ping',
        keyFile: keyFile(`${generatePrivateKey()}\n`),
        fetch: through(s),
      }),
    ).rejects.toThrow();
    expect((await s.gateHealth()).receipts).toBe(0);
    expect(
      s.logs.filter((line) => line.includes('"msg":"request"') && line.includes('"path":"/api/ping"')),
    ).toHaveLength(1);
  });

  it('can be given a higher limit', async () => {
    const s = await startSeller(base, {
      reader: new RecordedChainReader([]),
      clock: { now: Date.now() },
      seller: { paidRoutes: { 'GET /api/ping': { price: '$0.05', description: 'dearer' } } },
    });
    sellers.push(s);
    const outcome = await runAgent({
      url: 'http://seller.test/api/ping',
      keyFile: keyFile(`${generatePrivateKey()}\n`),
      maxAmount: 50_000n,
      fetch: through(s),
    });
    expect(outcome.receiptId).not.toBeNull();
  });

  it('returns a free response as it is, with no receipt and no payment', async () => {
    const s = await startSeller(base);
    sellers.push(s);
    const outcome = await runAgent({
      url: 'http://seller.test/health',
      keyFile: keyFile(`${generatePrivateKey()}\n`),
      fetch: through(s),
    });
    expect(outcome).toMatchObject({
      ok: true,
      status: 200,
      receiptId: null,
      settlement: null,
      body: { ok: true },
    });
  });

  it('ignores a receipt header that is not a receipt id', async () => {
    const outcome = await runAgent({
      url: 'http://seller.test/anything',
      keyFile: keyFile(`${generatePrivateKey()}\n`),
      fetch: async () =>
        new Response('plain text', { status: 200, headers: { [RECEIPT_HEADER]: 'not-an-id' } }),
    });
    expect(outcome).toMatchObject({ ok: true, receiptId: null, body: 'plain text' });
  });

  describe('the key file', () => {
    const marker = 'MARKER-THAT-MUST-NEVER-BE-PRINTED';
    it.each([
      ['a file with the wrong content', () => keyFile(`${marker}\n`)],
      ['a missing file', () => join(tmpdir(), 'allegedly-no-such-key-file')],
      ['an oversized file', () => keyFile(`${marker}${'a'.repeat(5000)}`)],
    ])('is rejected for %s without echoing any of it', async (_label, make) => {
      const failure = await runAgent({
        url: 'http://seller.test/x',
        keyFile: make(),
        fetch: async () => new Response(''),
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).not.toContain(marker);
      expect((failure as Error).message).toMatch(/payer key file/);
    });
  });
});
