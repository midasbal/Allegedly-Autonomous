import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  advertAsExtension,
  buildAdvert,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
  parseJsonLines,
  verifyAgentLog,
  type AgentLogEntry,
  type AdvertPayee,
} from '@allegedly-autonomous/core';
import { RECEIPT_HEADER } from '@allegedly-autonomous/gate';
import {
  newWorld,
  nativeReader,
  type NativeWorld,
} from '../../../packages/core/test/support/native-world.js';
import { throwawayAccount } from '../../../packages/core/test/support/ccd-tx.js';
import { runAgent } from '../src/agent.js';
import { NETWORK } from '../src/config.js';

// The agent's own hash-chained log: one entry for every payment attempt, written before runAgent returns, surviving restarts.
const USDC = '0x036CbD53842c5426634e7929541EC2318f3dCF7e';
const TOKEN = '9a06000000000000';
const RECEIPT = 'ab'.repeat(32);
const TX = `0x${'cd'.repeat(32)}`;
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};
const sellerEvm = privateKeyToAccount(generatePrivateKey());
const sellerKey = bytesToHex(compressPublicKey(hexToBytes(sellerEvm.publicKey)));
const owner = throwawayAccount();
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'allegedly-agent-log-'));
  dirs.push(dir);
  return dir;
};
const keyFile = (): { path: string; address: string } => {
  const key = generatePrivateKey();
  const path = join(tmp(), 'payer.key');
  writeFileSync(path, `${key}\n`, { mode: 0o600 });
  return { path, address: privateKeyToAccount(key).address };
};
const world = (): NativeWorld =>
  newWorld({
    agents: {
      [TOKEN]: {
        owner: owner.address,
        wallet: null,
        externalKey: { namespace: NETWORK, publicKey: sellerKey },
      },
    },
    evmKeys: { [`${NETWORK}|${sellerKey}`]: { owner: owner.address } },
  });
const goodPayee: AdvertPayee = { evm: { namespace: NETWORK, publicKey: sellerKey, agentToken: TOKEN } };
const advert = (payee?: AdvertPayee) =>
  buildAdvert({
    policy: { id: 'p', version: '1', allowedNetworks: [NETWORK] },
    paymentNetwork: NETWORK,
    genesisHash: TESTNET_GENESIS_HASH,
    registry: TESTNET_REGISTRY,
    ...(payee ? { payee } : {}),
  });

interface Seller {
  fetch: typeof fetch;
  payments: number;
}
/** A seller whose answers the test chooses. `after` is what it answers to a request that carries a payment. */
const sellerOf = (options: {
  free?: boolean;
  payee?: AdvertPayee;
  after?: 'paid' | 'refused' | 'crash';
  noReceiptHeader?: boolean;
}): Seller => {
  const seller: Seller = { payments: 0, fetch: undefined as unknown as typeof fetch };
  const required = {
    x402Version: 2,
    error: 'payment required',
    resource: { url: 'http://seller.test/api/ping', description: 'ping', mimeType: 'application/json' },
    accepts: [
      {
        scheme: 'exact',
        network: NETWORK,
        asset: USDC,
        amount: '1000',
        payTo: sellerEvm.address,
        maxTimeoutSeconds: 60,
        extra: { name: 'USDC', version: '2' },
      },
    ],
    extensions: { [ACCOUNTABILITY_EXTENSION_KEY]: advertAsExtension(advert(options.payee)) },
  };
  seller.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (options.free === true) return new Response('{"ok":true}', { status: 200 });
    const request = new Request(input, init);
    if (request.headers.get('payment-signature') !== null) {
      seller.payments++;
      if (options.after === 'crash') throw new Error('connection reset');
      if (options.after === 'refused')
        return new Response('{"error":"no"}', {
          status: 402,
          headers: options.noReceiptHeader ? {} : { [RECEIPT_HEADER]: RECEIPT },
        });
      return new Response('{"pong":true}', {
        status: 200,
        headers: {
          [RECEIPT_HEADER]: RECEIPT,
          'payment-response': Buffer.from(
            JSON.stringify({ success: true, transaction: TX, network: NETWORK, payer: 'x' }),
          ).toString('base64'),
        },
      });
    }
    return new Response('{}', {
      status: 402,
      headers: { 'payment-required': Buffer.from(JSON.stringify(required)).toString('base64') },
    });
  }) as typeof fetch;
  return seller;
};
const entriesOf = (path: string): AgentLogEntry[] => {
  const parsed = parseJsonLines(readFileSync(path, 'utf8'));
  if (!parsed.ok) throw new Error('not JSON');
  return parsed.values as AgentLogEntry[];
};
const run = (
  seller: Seller,
  logFile: string,
  payerKey: string,
  over: Partial<Parameters<typeof runAgent>[0]> = {},
) =>
  runAgent({
    url: 'http://seller.test/api/ping',
    keyFile: payerKey,
    fetch: seller.fetch,
    reader: nativeReader(world()),
    trustedModules: MODULES,
    preflight: 'skip',
    logFile,
    ...over,
  });

describe('the agent log, one entry for every payment attempt', () => {
  it('a paid call: the receipt id the seller named, the settlement, the payment, the payee check, and the outcome', async () => {
    const payer = keyFile();
    const logFile = join(tmp(), 'agent-log.jsonl');
    const outcome = await run(sellerOf({ payee: goodPayee }), logFile, payer.path, { payee: 'require' });
    expect(outcome.ok).toBe(true);
    const entries = entriesOf(logFile);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      seq: '1',
      sellerOrigin: 'http://seller.test',
      receiptIdHeader: RECEIPT,
      settlementTx: TX,
      rail: 'evm',
      payer: payer.address,
      payTo: sellerEvm.address,
      amount: '1000',
      asset: USDC,
      outcome: 'paid',
      prev: '0'.repeat(64),
      payeeCheck: {
        policy: 'require',
        checked: true,
        accountable: true,
        reason: 'accountable',
        owner: owner.address,
        token: TOKEN,
      },
    });
    expect(entries[0]!.block).toEqual({ height: '1000', hash: 'b'.repeat(64) });
    expect(verifyAgentLog(entries).ok).toBe(true);
  });

  it('is written before the call returns: the file holds the entry when the outcome arrives', async () => {
    const logFile = join(tmp(), 'agent-log.jsonl');
    const pending = run(sellerOf({ payee: goodPayee }), logFile, keyFile().path);
    await pending;
    expect(existsSync(logFile)).toBe(true);
    expect(entriesOf(logFile)).toHaveLength(1);
  });

  it('a payment the agent declined to sign is an entry too: payee_refused, no receipt, no settlement, nothing signed', async () => {
    const seller = sellerOf({});
    const logFile = join(tmp(), 'agent-log.jsonl');
    const outcome = await run(seller, logFile, keyFile().path, { payee: 'require' });
    expect(outcome.ok).toBe(false);
    expect(seller.payments).toBe(0);
    expect(entriesOf(logFile)[0]).toMatchObject({
      outcome: 'payee_refused',
      receiptIdHeader: null,
      settlementTx: null,
      payTo: sellerEvm.address,
      payeeCheck: { policy: 'require', checked: true, accountable: false, reason: 'payee_not_advertised' },
    });
  });

  it('a payment the seller refused after it was signed: the receipt id of the refusal, no settlement', async () => {
    const logFile = join(tmp(), 'agent-log.jsonl');
    const outcome = await run(sellerOf({ payee: goodPayee, after: 'refused' }), logFile, keyFile().path);
    expect(outcome.status).toBe(402);
    expect(entriesOf(logFile)[0]).toMatchObject({
      outcome: 'seller_refused',
      receiptIdHeader: RECEIPT,
      settlementTx: null,
    });
  });

  it('a seller that names no receipt: the entry says so (a null receipt id), which is what an omission looks like to the audit', async () => {
    const logFile = join(tmp(), 'agent-log.jsonl');
    await run(
      sellerOf({ payee: goodPayee, after: 'refused', noReceiptHeader: true }),
      logFile,
      keyFile().path,
    );
    expect(entriesOf(logFile)[0]).toMatchObject({ receiptIdHeader: null });
  });

  it('a call that fails after the agent signed is an entry (failed), and the error is still thrown', async () => {
    const logFile = join(tmp(), 'agent-log.jsonl');
    await expect(
      run(sellerOf({ payee: goodPayee, after: 'crash' }), logFile, keyFile().path),
    ).rejects.toThrow();
    expect(entriesOf(logFile)[0]).toMatchObject({
      outcome: 'failed',
      receiptIdHeader: null,
      payTo: sellerEvm.address,
    });
  });

  it('a free route, which asks for no payment, makes no entry and no file', async () => {
    const logFile = join(tmp(), 'agent-log.jsonl');
    const outcome = await run(sellerOf({ free: true }), logFile, keyFile().path);
    expect(outcome.ok).toBe(true);
    expect(existsSync(logFile)).toBe(false);
  });

  it('without a log file the agent keeps none and works as before', async () => {
    const outcome = await run(sellerOf({ payee: goodPayee }), undefined as never, keyFile().path, {
      logFile: undefined as never,
    });
    expect(outcome.ok).toBe(true);
  });
});

describe('the agent log survives restarts', () => {
  it('each run opens the file, verifies it and goes on from its head: three runs are one chain', async () => {
    const logFile = join(tmp(), 'agent-log.jsonl');
    const payer = keyFile();
    for (let i = 0; i < 3; i++) await run(sellerOf({ payee: goodPayee }), logFile, payer.path);
    const entries = entriesOf(logFile);
    expect(entries.map((x) => x.seq)).toEqual(['1', '2', '3']);
    expect(entries[1]!.prev).toBe(entries[0]!.hash);
    expect(entries[2]!.prev).toBe(entries[1]!.hash);
    expect(verifyAgentLog(entries)).toMatchObject({ ok: true, count: 3 });
  });

  it('a half-written last line, which a crash leaves, is cut off and the chain goes on', async () => {
    const logFile = join(tmp(), 'agent-log.jsonl');
    await run(sellerOf({ payee: goodPayee }), logFile, keyFile().path);
    appendFileSync(logFile, '{"seq":"2","seller');
    await run(sellerOf({ payee: goodPayee }), logFile, keyFile().path);
    expect(verifyAgentLog(entriesOf(logFile))).toMatchObject({ ok: true, count: 2 });
  });

  it('a log that has been altered is not written to, and the error says what went ahead', async () => {
    const logFile = join(tmp(), 'agent-log.jsonl');
    const seller = sellerOf({ payee: goodPayee });
    await run(seller, logFile, keyFile().path);
    const original = readFileSync(logFile, 'utf8');
    const altered = original.replace('"amount":"1000"', '"amount":"1"');
    writeFileSync(logFile, altered);
    await expect(run(seller, logFile, keyFile().path)).rejects.toThrow(
      /agent log could not be written.*went ahead.*receipt/,
    );
    expect(readFileSync(logFile, 'utf8')).toBe(altered);
    expect(seller.payments).toBe(2);
  });
});
