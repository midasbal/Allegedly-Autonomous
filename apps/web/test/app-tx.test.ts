import { AccountAddress } from '@concordium/web-sdk';
import { PUBLIC_OWNER_CALLS, checkOwnerTransaction, parseOwnerTransaction } from '@allegedly-autonomous/core';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/lib/app/errors';
import {
  buildUnsignedTransaction,
  runSponsoredCall,
  signedEnergy,
  type SponsoredDeps,
} from '../src/lib/app/tx';

// The transaction the page builds, judged by the backend's own parser and checker (the same functions the sponsor runs), and the
// order of the calls. The wallet, the node and the service are stand-ins; the building and the checking are the real ones.
const SPONSOR = AccountAddress.fromBuffer(new Uint8Array(32).fill(3)).address;
const SENDER = AccountAddress.fromBuffer(new Uint8Array(32).fill(9)).address;
const REGISTRY = {
  keyRegistry: { index: '15000', subindex: '0' },
  agentRegistry: { index: '15001', subindex: '0' },
};
const NOW = 1_800_000_000;

const args = (over: Partial<Parameters<typeof buildUnsignedTransaction>[0]> = {}) => ({
  sender: SENDER,
  sponsor: SPONSOR,
  contract: REGISTRY.agentRegistry,
  receiveName: 'CIS-8004.revoke',
  parameterHex: '0a0b0c',
  energy: 3000,
  nonce: 41n,
  expiryEpochSeconds: NOW + 360,
  ...over,
});

describe('the unsigned transaction', () => {
  it('is what the backend’s parser reads as an unsigned version 1 transaction', () => {
    const json = buildUnsignedTransaction(args());
    const parsed = parseOwnerTransaction(json, { unsigned: true });
    expect(parsed).not.toBeNull();
    expect(parsed?.sender).toBe(SENDER);
    expect(parsed?.sponsor).toBe(SPONSOR);
    expect(parsed?.sponsorNumSignatures).toBe('1');
    expect(parsed?.receiveName).toBe('CIS-8004.revoke');
    expect(parsed?.amount).toBe('0');
    expect(parsed?.nonce).toBe('41');
    expect(parsed?.energy).toBe('3000');
  });

  it('has its header numbers as integers, the sponsor named once, and no signature on it', () => {
    const json = buildUnsignedTransaction(args()) as {
      version: number;
      header: Record<string, unknown>;
      signatures: Record<string, unknown>;
    };
    expect(json.version).toBe(1);
    for (const field of ['nonce', 'expiry', 'executionEnergyAmount', 'numSignatures'])
      expect(Number.isInteger(json.header[field]), field).toBe(true);
    expect(json.header['numSignatures']).toBe(1);
    expect(json.header['sponsor']).toEqual({ account: SPONSOR, numSignatures: 1 });
    expect(Object.keys(json.signatures['sender'] as object)).toHaveLength(0);
  });

  it('passes the sponsor’s own check for each call it sponsors, and fails it where it should', () => {
    for (const [name, spec] of Object.entries(PUBLIC_OWNER_CALLS)) {
      const parsed = parseOwnerTransaction(
        buildUnsignedTransaction(
          args({
            receiveName: name,
            contract: REGISTRY[spec.registry],
            energy: spec.maxEnergy,
            parameterHex: name === 'CIS-8004.setMetadata' ? '' : '0a',
          }),
        ),
        { unsigned: true },
      );
      expect(parsed, name).not.toBeNull();
      // setMetadata needs a well-formed parameter; the others are judged on the transaction alone
      if (name === 'CIS-8004.setMetadata') continue;
      expect(
        checkOwnerTransaction(parsed!, {
          sponsor: SPONSOR,
          registry: REGISTRY,
          nowUnix: NOW,
          calls: PUBLIC_OWNER_CALLS,
        }),
        name,
      ).toBeNull();
    }
    const over = parseOwnerTransaction(buildUnsignedTransaction(args({ energy: 7001 })), { unsigned: true })!;
    expect(
      checkOwnerTransaction(over, {
        sponsor: SPONSOR,
        registry: REGISTRY,
        nowUnix: NOW,
        calls: PUBLIC_OWNER_CALLS,
      }),
    ).toBe('energy_too_high');
    const late = parseOwnerTransaction(buildUnsignedTransaction(args({ expiryEpochSeconds: NOW + 601 })), {
      unsigned: true,
    })!;
    expect(
      checkOwnerTransaction(late, {
        sponsor: SPONSOR,
        registry: REGISTRY,
        nowUnix: NOW,
        calls: PUBLIC_OWNER_CALLS,
      }),
    ).toBe('expiry_too_far');
  });

  it('sizes the energy at about twice the dry run, within the sponsor’s cap', () => {
    expect(signedEnergy(2247, 7000)).toBe(4494);
    expect(signedEnergy(5000, 7000)).toBe(7000);
    expect(signedEnergy(100, 7000)).toBe(1000);
  });
});

// ---- the order of the calls ----
function harness(
  over: {
    transactions?: Record<string, unknown>;
    failOnChain?: boolean;
    reject?: 'sign' | 'send';
    sendFailsWithSchema?: boolean;
  } = {},
) {
  const log: string[] = [];
  const bodies: Record<string, unknown> = {};
  let clock = NOW * 1000;
  const info = {
    sponsor: SPONSOR,
    registries: REGISTRY,
    calls: Object.fromEntries(
      Object.entries(PUBLIC_OWNER_CALLS).map(([n, s]) => [
        n,
        { registry: s.registry, maxExecutionEnergy: s.maxEnergy },
      ]),
    ),
    revoke: { entrypoint: 'CIS-8004.revoke', reason: 'revoked by its owner on the demo site' },
    challengeTtlSeconds: 120,
    budget: { remainingCount: 10, exhausted: false },
  };
  const deps: SponsoredDeps = {
    info: info as never,
    sender: SENDER,
    reader: {
      finalizedBlock: () => Promise.resolve({ hash: 'ab'.repeat(32), height: '100', slotTime: 'x' } as never),
      accountKeys: () => Promise.resolve({ credentials: { '0': { threshold: 1, keys: {} } } } as never),
      moduleRefAt: () => Promise.resolve('cd'.repeat(32)),
      encodeParameter: () => Promise.resolve('0a0b0c'),
      transactionByHash: (hash: string) => {
        log.push(`node:transactionByHash`);
        return Promise.resolve({
          hash,
          finalized: true,
          success: over.failOnChain !== true,
          blockHash: 'ef'.repeat(32),
          cost: '1234',
        } as never);
      },
    },
    facts: {
      nextNonce: () => {
        log.push('node:nonce');
        return Promise.resolve(41n);
      },
      dryRunEnergy: () => {
        log.push('node:dryRun');
        return Promise.resolve(2247);
      },
      schemaFor: () => Promise.resolve({ type: 'ModuleSchema', value: 'AAAA' }),
    },
    api: ((method: string, path: string, body?: unknown) => {
      log.push(`${method} ${path}`);
      bodies[path] = body;
      if (path === 'sponsor/challenge')
        return Promise.resolve({
          status: 200,
          body: { challengeId: 'c1', message: 'sign this' },
          headers: new Headers(),
        });
      if (path === 'sponsor/transaction')
        return Promise.resolve({
          status: 200,
          body: { transaction: { signed: 'by-sponsor' }, reservationId: 'r1' },
          headers: new Headers(),
        });
      return Promise.resolve({ status: 200, body: { status: 'ok' }, headers: new Headers() });
    }) as never,
    wallet: {
      signMessage: (_a, message) => {
        log.push('wallet:signMessage');
        bodies['signed-message'] = message;
        if (over.reject === 'sign') return Promise.reject(new AppError('user_rejected'));
        return Promise.resolve({ 0: { 0: 'ff' } });
      },
      sendSponsored: (_a, t, schema) => {
        log.push(schema === undefined ? 'wallet:send(no schema)' : 'wallet:send(schema)');
        bodies['sent'] = t;
        if (over.reject === 'send') return Promise.reject(new AppError('user_rejected'));
        if (over.sendFailsWithSchema === true && schema !== undefined)
          return Promise.reject(new AppError('concordium_wallet_locked', 'bad schema'));
        return Promise.resolve('1'.repeat(64));
      },
    },
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
  };
  return { deps, log, bodies };
}

const REVOKE = {
  contractName: 'CIS-8004' as const,
  entrypoint: 'revoke',
  json: { reason: { Some: ['x'] }, token_id: '00' },
  tokenId: '00',
};

describe('a sponsored call, in the backend’s order', () => {
  it('goes: nonce, dry run, challenge, wallet signs, sponsor signs, wallet sends, report, finalization', async () => {
    const h = harness();
    const result = await runSponsoredCall(h.deps, REVOKE);
    const order = h.log.filter((l) => !l.startsWith('node:transactionByHash'));
    expect(order).toEqual([
      'node:nonce',
      'node:dryRun',
      'POST sponsor/challenge',
      'wallet:signMessage',
      'POST sponsor/transaction',
      'wallet:send(schema)',
      'POST sponsor/report',
    ]);
    expect(result.transaction).toBe('1'.repeat(64));
    expect(result.block).toBe('ef'.repeat(32));
    expect(result.costMicroCcd).toBe('1234');
  });

  it('sends the same unsigned transaction to the challenge and to the sponsor, which the sponsor’s parser accepts', async () => {
    const h = harness();
    await runSponsoredCall(h.deps, REVOKE);
    const challenge = h.bodies['sponsor/challenge'] as {
      account: string;
      transaction: unknown;
      tokenId: string;
    };
    const transaction = h.bodies['sponsor/transaction'] as {
      challengeId: string;
      signature: unknown;
      transaction: unknown;
      tokenId: string;
    };
    expect(challenge.account).toBe(SENDER);
    expect(challenge.tokenId).toBe('00');
    expect(transaction.transaction).toEqual(challenge.transaction);
    expect(transaction.challengeId).toBe('c1');
    expect(transaction.signature).toEqual({ 0: { 0: 'ff' } });
    expect(parseOwnerTransaction(challenge.transaction, { unsigned: true })).not.toBeNull();
    // the wallet signs the sponsor's message, not anything the page made up
    expect(h.bodies['signed-message']).toBe('sign this');
    // and the wallet is handed the sponsor's signed transaction, not the page's own
    expect(h.bodies['sent']).toEqual({ signed: 'by-sponsor' });
  });

  it('reports the hash with the reservation', async () => {
    const h = harness();
    await runSponsoredCall(h.deps, REVOKE);
    expect(h.bodies['sponsor/report']).toEqual({ reservationId: 'r1', transaction: '1'.repeat(64) });
  });

  it('sizes the energy from the dry run (about twice, within the cap)', async () => {
    const h = harness();
    await runSponsoredCall(h.deps, REVOKE);
    const tx = parseOwnerTransaction(
      (h.bodies['sponsor/challenge'] as { transaction: unknown }).transaction,
      { unsigned: true },
    );
    expect(tx?.energy).toBe('4494');
  });

  it('does not send anything when the visitor declines to sign', async () => {
    const h = harness({ reject: 'sign' });
    await expect(runSponsoredCall(h.deps, REVOKE)).rejects.toMatchObject({ reason: 'user_rejected' });
    expect(h.log).not.toContain('POST sponsor/transaction');
    expect(h.log.some((l) => l.startsWith('wallet:send'))).toBe(false);
  });

  it('does not report or wait when the visitor declines the final approval, and does not retry on a decline', async () => {
    const h = harness({ reject: 'send' });
    await expect(runSponsoredCall(h.deps, REVOKE)).rejects.toMatchObject({ reason: 'user_rejected' });
    expect(h.log.filter((l) => l.startsWith('wallet:send'))).toEqual(['wallet:send(schema)']);
    expect(h.log).not.toContain('POST sponsor/report');
  });

  it('retries the wallet once without the schema when the wallet refuses it, and says so', async () => {
    const h = harness({ sendFailsWithSchema: true });
    const result = await runSponsoredCall(h.deps, REVOKE);
    expect(h.log.filter((l) => l.startsWith('wallet:send'))).toEqual([
      'wallet:send(schema)',
      'wallet:send(no schema)',
    ]);
    expect(result.schemaShown).toBe(false);
  });

  it('says a transaction that failed on chain failed, with its hash', async () => {
    const h = harness({ failOnChain: true });
    await expect(runSponsoredCall(h.deps, REVOKE)).rejects.toMatchObject({
      reason: 'transaction_failed_on_chain',
      detail: '1'.repeat(64),
    });
  });

  it('refuses a call the sponsor does not list, before touching the chain or the wallet', async () => {
    const h = harness();
    await expect(
      runSponsoredCall(h.deps, { contractName: 'CIS-8004', entrypoint: 'transfer', json: {} }),
    ).rejects.toMatchObject({ reason: 'entrypoint_not_allowed' });
    expect(h.log).toEqual([]);
  });

  it('refuses an account that needs several keys, before asking for any signature', async () => {
    const h = harness();
    h.deps.reader.accountKeys = () =>
      Promise.resolve({ credentials: { '0': { threshold: 2, keys: {} } } } as never);
    await expect(runSponsoredCall(h.deps, REVOKE)).rejects.toMatchObject({ reason: 'concordium_multisig' });
    expect(h.log).toEqual([]);
  });
});
