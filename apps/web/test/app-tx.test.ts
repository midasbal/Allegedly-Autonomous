import { AccountAddress, Transaction, buildBasicAccountSigner } from '@concordium/web-sdk';
import {
  PUBLIC_OWNER_CALLS,
  checkOwnerTransaction,
  parseOwnerTransaction,
  sponsorSignOwnerTransaction,
} from '@allegedly-autonomous/core';
import { describe, expect, it } from 'vitest';
import { sendSponsored, signMessageAs } from '../src/lib/app/concordium-wallet';
import { strictWallet, type StrictWallet } from './helpers/strict-concordium';
import { AppError } from '../src/lib/app/errors';
import { createAnnouncer, toastForStage } from '../src/lib/app/case-model';
import {
  REPORT_ATTEMPTS,
  REPORT_BACKOFF_MS,
  buildUnsignedTransaction,
  isRetryableReport,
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
// keys made for these tests: the sponsor's signs the transaction (the backend's own function), the visitor's signs the challenge
const SPONSOR_KEY = '11'.repeat(32);
const SENDER_KEY = '22'.repeat(32);

function harness(
  over: {
    failOnChain?: boolean;
    reject?: 'sign' | 'send';
    /** What the sponsor answers to the nth report (1 based): a status, or an AppError for a failed call. Default: 200. */
    report?: (attempt: number) => number | AppError;
    /** The transaction is final only this long (ms of the fake clock) after the wallet submitted it. Default: at once. */
    finalAfterMs?: number;
  } = {},
) {
  const log: string[] = [];
  const reportTimes: number[] = [];
  const slept: number[] = [];
  let submittedAt = 0;
  // the wallet is the real wallet module over a stand-in provider that rejects any call that is not in the package's shapes
  const stub: StrictWallet = strictWallet({
    signerKeyHex: SENDER_KEY,
    ...(over.reject ? { reject: over.reject } : {}),
  });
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
        const final = clock - submittedAt >= (over.finalAfterMs ?? 0);
        // before it is final: unknown to the node at first, then in a block (as a node answers right after a submission)
        if (!final && clock - submittedAt < (over.finalAfterMs ?? 0) / 2) return Promise.resolve(null);
        return Promise.resolve({
          hash,
          finalized: final,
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
      if (path === 'sponsor/transaction') {
        // what the backend does: parse the unsigned transaction, then sign it as the sponsor (core's own function)
        const parsed = parseOwnerTransaction((body as { transaction: unknown }).transaction, {
          unsigned: true,
        });
        return sponsorSignOwnerTransaction(parsed!, buildBasicAccountSigner(SPONSOR_KEY)).then(
          (transaction) => ({
            status: 200,
            body: { transaction, reservationId: 'r1' },
            headers: new Headers(),
          }),
        );
      }
      if (path === 'sponsor/report') {
        reportTimes.push(clock);
        const answer = over.report?.(reportTimes.length) ?? 200;
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve({
          status: answer,
          body: { status: answer === 200 ? 'settled' : 'pending' },
          headers: new Headers(),
        });
      }
      return Promise.resolve({ status: 200, body: { status: 'ok' }, headers: new Headers() });
    }) as never,
    wallet: {
      signMessage: (account, message) => {
        log.push('wallet:signMessage');
        bodies['signed-message'] = message;
        return signMessageAs(stub.provider, account, message);
      },
      sendSponsored: (account, transaction) => {
        log.push('wallet:send');
        bodies['sent'] = transaction;
        submittedAt = clock;
        return sendSponsored(stub.provider, account, transaction);
      },
    },
    now: () => clock,
    sleep: (ms) => {
      slept.push(ms);
      clock += ms;
      return Promise.resolve();
    },
  };
  return { deps, log, bodies, stub, reportTimes, slept, started: NOW * 1000 };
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
      'wallet:send',
      'POST sponsor/report',
    ]);
    // and the stand-in wallet, which rejects any other shape, saw exactly one signMessage and one sendSponsoredTransaction
    expect(h.stub.calls).toEqual(['signMessage', 'sendSponsoredTransaction']);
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
    // the signature is what the wallet's signMessage returned: credential -> key -> 128 hex characters
    expect(Object.keys(transaction.signature as object)).toEqual(['0']);
    expect((transaction.signature as Record<string, Record<string, string>>)['0']?.['0']).toMatch(
      /^[0-9a-f]{128}$/,
    );
    expect(parseOwnerTransaction(challenge.transaction, { unsigned: true })).not.toBeNull();
    // the wallet signs the sponsor's message, not anything the page made up
    expect(h.bodies['signed-message']).toBe('sign this');
    expect(h.stub.signed).toEqual([{ message: 'sign this' }]);
  });

  it('hands the wallet Transaction.signableFromJSON of the sponsor’s JSON, with the account as a Base58 string and no schema', async () => {
    const h = harness();
    await runSponsoredCall(h.deps, REVOKE);
    // the page passed the sponsor's JSON through unchanged to the wallet module ...
    const sent = h.bodies['sent'] as { header: Record<string, unknown>; signatures: { sponsor: object } };
    expect(Object.keys(sent.signatures.sponsor)).toEqual(['0']);
    // ... which gave the wallet the parsed signable transaction (the stand-in rejects raw JSON, a string account, a schema argument)
    expect(h.stub.received).toBeDefined();
    expect(typeof h.stub.received?.account).toBe('string');
    expect(h.stub.received?.account).toBe(SENDER);
    const received = h.stub.received!.transaction;
    expect(received.version).toBe(1);
    expect(received.header.sender.address).toBe(SENDER);
    expect(received.header.sponsor?.account.address).toBe(SPONSOR);
    expect(received.header.nonce.value).toBe(41n);
    expect(received.header.executionEnergyAmount.value).toBe(4494n);
    // it is the same transaction as the sponsor's JSON, with the sponsor's signature on it
    expect((received as unknown as { signatures: object }).signatures).toEqual(sent.signatures);
    // the integer-header rule holds on what the sponsor returned, and on what the page sent to be signed
    for (const field of ['nonce', 'expiry', 'executionEnergyAmount', 'numSignatures'])
      expect(Number.isInteger(sent.header[field]), field).toBe(true);
  });

  it('passes the transaction hash with the report stage, so the page can name it while it waits', async () => {
    const h = harness();
    const stages: [string, string | undefined][] = [];
    h.deps.onStage = (s, d) => void stages.push([s, d]);
    await runSponsoredCall(h.deps, REVOKE);
    const names = stages.map(([s]) => s);
    expect(names.indexOf('report')).toBeGreaterThan(names.indexOf('wallet_approve'));
    expect(stages.find(([s]) => s === 'report')?.[1]).toBe('1'.repeat(64));
    // no stage before the wallet has submitted carries a hash
    expect(stages.filter(([s]) => s !== 'report' && s !== 'finalize').every(([, d]) => d === undefined)).toBe(
      true,
    );
  });

  it('raises the report stage once per transaction, however often the report or the wait is repeated, and once a toast says so', async () => {
    // the report is retried (503, then a pending answer) inside the wait for finalization: none of that raises the stage again
    const h = harness({
      finalAfterMs: 20_000,
      report: (n: number) =>
        n === 1 ? new AppError('chain_unavailable', undefined, 503) : n === 2 ? 202 : 200,
    });
    const stages: [string, string | undefined][] = [];
    const announce = createAnnouncer();
    const shown: string[] = [];
    h.deps.onStage = (s, d) => {
      stages.push([s, d]);
      const toast = toastForStage(s, d);
      if (toast !== null && announce(toast.key)) shown.push(`${toast.title} ${d ?? ''}`.trim());
    };
    await runSponsoredCall(h.deps, REVOKE);
    expect(h.reportTimes.length).toBeGreaterThan(1);
    expect(stages.filter(([s]) => s === 'report')).toHaveLength(1);
    expect(shown).toEqual([`Transaction submitted ${'1'.repeat(64)}`]);
  });

  it('shows "Transaction submitted" once for a hash, however many times it is raised, and once for each of two transactions', () => {
    const announce = createAnnouncer();
    const hash = (c: string) => c.repeat(64);
    const shown: string[] = [];
    for (const d of [hash('a'), hash('a'), hash('b'), hash('a'), hash('b')]) {
      const toast = toastForStage('report', d);
      if (toast !== null && announce(toast.key)) shown.push(d.slice(0, 1));
    }
    expect(shown).toEqual(['a', 'b']);
    // a toast with no key is always shown, and the wait's other stages make none
    expect(announce(undefined)).toBe(true);
    expect(announce(undefined)).toBe(true);
    expect(toastForStage('finalize', '3')).toBeNull();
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
    expect(h.log.filter((l) => l.startsWith('wallet:send'))).toEqual(['wallet:send']);
    expect(h.stub.calls.filter((c) => c === 'sendSponsoredTransaction')).toHaveLength(1);
    expect(h.log).not.toContain('POST sponsor/report');
  });

  describe('the report of the fee to the sponsor', () => {
    const unavailable = () => new AppError('chain_unavailable', undefined, 503);

    it('is tried again after a 503, in step with the wait for finalization, and the step is not blocked by it', async () => {
      const h = harness({ report: (n) => (n === 1 ? unavailable() : 200) });
      const result = await runSponsoredCall(h.deps, REVOKE);
      // the first try failed, the second (after the transaction was final, at once) settled it
      expect(h.reportTimes).toHaveLength(2);
      expect(result.reportNote).toBeNull();
      // the transaction was final at the first look: the visitor waited for nothing on account of the report
      expect(h.slept).toEqual([]);
    });

    it('is tried again while the sponsor says "pending" (202), with a growing wait between tries', async () => {
      // the transaction is final 60 s after it was submitted; the sponsor says pending until it has it
      const h = harness({ finalAfterMs: 60_000, report: (n) => (n < 4 ? 202 : 200) });
      const result = await runSponsoredCall(h.deps, REVOKE);
      expect(h.reportTimes.length).toBe(4);
      const gaps = h.reportTimes.slice(1).map((t, i) => t - h.reportTimes[i]!);
      // each gap is at least the wait that follows that try (the loop looks every 2.5 s, so a try is made at the first look after it)
      gaps.forEach((gap, i) => expect(gap).toBeGreaterThanOrEqual(REPORT_BACKOFF_MS[i]!));
      expect(gaps[1]!).toBeGreaterThanOrEqual(gaps[0]!);
      expect(result.reportNote).toBeNull();
      // and it never delayed the finalization: every sleep was the loop's own 2.5 s
      expect(new Set(h.slept)).toEqual(new Set([2500]));
    });

    it('is tried a small, bounded number of times, then given up, and the step still succeeds', async () => {
      const h = harness({ finalAfterMs: 120_000, report: unavailable });
      const result = await runSponsoredCall(h.deps, REVOKE);
      expect(h.reportTimes.length).toBeLessThanOrEqual(REPORT_ATTEMPTS);
      expect(h.reportTimes.length).toBe(REPORT_ATTEMPTS);
      expect(result.transaction).toBe('1'.repeat(64));
      expect(result.reportNote).toMatch(/chain_unavailable/);
      expect(result.reportNote).toMatch(/given up after 8 tries/);
      expect(result.reportNote).toMatch(/settles it after the transaction's expiry/);
    });

    it('is tried only once when a repeat cannot change the answer', async () => {
      for (const status of [400, 403, 404, 429]) {
        const h = harness({
          finalAfterMs: 20_000,
          report: () => new AppError(`refused_${status}`, undefined, status),
        });
        const result = await runSponsoredCall(h.deps, REVOKE);
        expect(h.reportTimes, String(status)).toHaveLength(1);
        expect(result.reportNote, String(status)).toBe(`refused_${status}`);
      }
    });

    it('is tried again when the service is unreachable or slow, not for anything else', () => {
      expect(isRetryableReport(new AppError('backend_unreachable'))).toBe(true);
      expect(isRetryableReport(new AppError('backend_timeout', undefined, 504))).toBe(true);
      expect(isRetryableReport(new AppError('chain_unavailable', undefined, 503))).toBe(true);
      expect(isRetryableReport(new AppError('internal_error', undefined, 502))).toBe(true);
      expect(isRetryableReport(new Error('something odd'))).toBe(true);
      for (const status of [400, 403, 404, 409, 429])
        expect(isRetryableReport(new AppError('x', undefined, status))).toBe(false);
    });

    it('sends the same report each time: the reservation and the transaction, nothing else', async () => {
      const bodies: unknown[] = [];
      const h = harness({ finalAfterMs: 20_000, report: (n) => (n < 3 ? 202 : 200) });
      const original = h.deps.api!;
      h.deps.api = ((method: string, path: string, body?: unknown) => {
        if (path === 'sponsor/report') bodies.push(body);
        return original(method, path, body);
      }) as never;
      await runSponsoredCall(h.deps, REVOKE);
      expect(bodies.length).toBeGreaterThanOrEqual(3);
      for (const body of bodies) expect(body).toEqual({ reservationId: 'r1', transaction: '1'.repeat(64) });
    });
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
