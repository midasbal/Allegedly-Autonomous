import { describe, expect, it } from 'vitest';
import { checkAttestation } from '../src/attestation-sdk.js';
import type { AttestationDecoded } from '../src/attestation.js';
import { attestationNonce, formatAnchor, presentationSha256 } from '../src/attestation.js';
import {
  bareWorldReader,
  loadAttestationFixture,
  loadWrongResourceFixture,
  worldOf,
} from './support/attestation-world.js';

// The real SDK verifier, over a RECORDED real presentation (test/fixtures/attestation/fixture.json). Only the node's answers
// are changed, one at a time, so each check is failed on its own. The checks and their order are in src/attestation.ts.
const fx = loadAttestationFixture();

const run = async (
  over: Parameters<typeof worldOf>[1] = {},
  args: {
    presentation?: unknown;
    owner?: string;
    token?: string;
    pinned?: typeof fx.pinned;
    requirement?: typeof fx.requirement;
  } = {},
) => {
  const world = worldOf(fx, over);
  const reader = bareWorldReader(world);
  const out = await checkAttestation({
    reader,
    presentation: args.presentation === undefined ? fx.presentation : args.presentation,
    anchor: world.anchor,
    requirement: args.requirement ?? fx.requirement,
    tokenAddress: args.token ?? fx.tokenAddress,
    owner: args.owner ?? fx.owner,
    block: args.pinned ?? fx.pinned,
    network: 'Testnet',
  });
  return { ...out, reader };
};
const failedChecks = (d: AttestationDecoded): string[] =>
  d.checks.filter((c) => c.result === 'fail').map((c) => c.name);

describe('the recorded presentation, with the node saying what it said', () => {
  it('is valid: every check passes and the facts are the verified ones', async () => {
    const { decoded, nodeReads } = await run();
    expect(decoded.checks.map((c) => [c.name, c.result])).toEqual([
      ['hash', 'pass'],
      ['proof', 'pass'],
      ['status', 'pass'],
      ['owner', 'pass'],
      ['nonce', 'pass'],
      ['context', 'pass'],
      ['freshness', 'pass'],
      ['statement:minAge', 'pass'],
      ['statement:idNotExpired', 'pass'],
      ['statement:countryIn', 'pass'],
    ]);
    expect(decoded.status).toBe('valid');
    expect(decoded.presentationSha256).toBe(fx.presentationSha256);
    expect(decoded.credential).toEqual({ credId: fx.credId, account: fx.owner, status: 'Active' });
    expect(decoded.contextBlock?.hash).toBe(fx.contextBlock.hash);
    expect(decoded.contextBlock?.ageSeconds).toMatch(/^[1-9][0-9]*$/);
    expect(decoded.statements.map((s) => s.attributeTag)).toEqual([
      'dob',
      'idDocExpiresAt',
      'countryOfResidence',
    ]);
    expect(nodeReads.map((r) => r.id)).toEqual(['accountByCredId', 'cryptographicParameters', 'blockInfo']);
    expect(nodeReads[0]).toMatchObject({ credId: fx.credId, blockHash: fx.pinned.hash });
    expect(nodeReads[2]).toMatchObject({ blockHash: fx.contextBlock.hash });
  });

  it('the nonce in the fixture is the one the grammar says', async () => {
    const { decoded } = await run();
    expect(decoded.checks.find((c) => c.name === 'nonce')?.result).toBe('pass');
    expect(attestationNonce(fx.tokenAddress, fx.owner)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('each check fails on its own', () => {
  it('hash: one changed byte of the presentation, and no chain read is made', async () => {
    const changed = JSON.parse(JSON.stringify(fx.presentation)) as typeof fx.presentation;
    (changed['proof'] as { created: string }).created = '2026-12-03T00:00:00.001Z';
    const { decoded, nodeReads, reader } = await run({}, { presentation: changed });
    expect(failedChecks(decoded)).toEqual(['hash']);
    expect(decoded.checks.find((c) => c.name === 'hash')?.detail).toBe('mismatch');
    expect(decoded.status).toBe('invalid');
    expect(nodeReads).toEqual([]);
    expect(reader.calls).toEqual([]);
  });

  it('hash: no anchor on the agent, and an anchor that is not the grammar', async () => {
    const none = await run({ anchor: null });
    expect(none.decoded.checks[0]).toEqual({ name: 'hash', result: 'fail', detail: 'anchor_absent' });
    const bad = await run({ anchor: `v=2;sha256=${fx.presentationSha256}` });
    expect(bad.decoded.checks[0]).toEqual({ name: 'hash', result: 'fail', detail: 'anchor_malformed' });
    expect(none.reader.calls).toEqual([]);
  });

  it('proof: a proof that does not verify (one statement edited after proving)', async () => {
    const forged = JSON.parse(JSON.stringify(fx.presentation)) as typeof fx.presentation;
    const vc = (
      forged['verifiableCredential'] as { credentialSubject: { statement: { upper: string }[] } }[]
    )[0]!;
    vc.credentialSubject.statement[0]!.upper = '20250101';
    const { decoded } = await run({ anchor: formatAnchor('0'.repeat(64)) }, { presentation: forged });
    // the anchor is the hash of the forged presentation, so only the proof can catch it
    const { presentationSha256 } = await import('../src/attestation.js');
    const sha = presentationSha256(forged);
    const again = await run({ anchor: formatAnchor(sha) }, { presentation: forged });
    expect(decoded.checks[0]?.detail).toBe('mismatch');
    expect(failedChecks(again.decoded)).toEqual(['proof']);
    expect(again.decoded.checks.find((c) => c.name === 'proof')?.detail).toBe('verification_failed');
    expect(again.decoded.checks.slice(2).every((c) => c.result === 'skip')).toBe(true);
  });

  it('proof: a credential the node does not know', async () => {
    const { decoded } = await run({ account: null });
    expect(failedChecks(decoded)).toEqual(['proof']);
    expect(decoded.checks.find((c) => c.name === 'proof')?.detail).toBe('credential_not_found');
  });

  it('status: a credential that is not yet active or has expired at the pinned block', async () => {
    const future = await run({ account: { ...fx.account, createdAt: '209901' } });
    expect(failedChecks(future.decoded)).toEqual(['status']);
    expect(future.decoded.checks.find((c) => c.name === 'status')?.detail).toBe('notactivated');
    const past = await run({ account: { ...fx.account, validTo: '202001' } });
    expect(failedChecks(past.decoded)).toEqual(['status']);
    expect(past.decoded.checks.find((c) => c.name === 'status')?.detail).toBe('expired');
    expect(past.decoded.credential?.status).toBe('Expired');
  });

  it('owner: the credential belongs to another account than the agent owner', async () => {
    const other = await run({
      account: { ...fx.account, accountAddress: '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann' },
    });
    expect(failedChecks(other.decoded)).toEqual(['owner']);
    const asked = await run({}, { owner: '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann' });
    // another owner than the one the nonce was made for fails both the account and the nonce
    expect(failedChecks(asked.decoded)).toEqual(['owner', 'nonce']);
  });

  it('nonce: the same presentation offered for another agent token', async () => {
    const { decoded } = await run({}, { token: 'AnotherTokenAddress' });
    expect(failedChecks(decoded)).toEqual(['nonce']);
  });

  it('resource id: a real proof whose nonce is right for this agent and owner and whose resource id is another string', async () => {
    const wrong = loadWrongResourceFixture();
    // the nonce in the presentation is exactly the one this agent and owner call for: only the resource id differs
    expect(wrong.nonce).toBe(attestationNonce(fx.tokenAddress, fx.owner));
    const sha = presentationSha256(wrong.presentation);
    expect(sha).toBe(wrong.presentationSha256);
    const { decoded } = await run({ anchor: formatAnchor(sha) }, { presentation: wrong.presentation });
    // everything else about it is right: it is anchored, the proof verifies, the credential is the owner's and Active
    expect(decoded.checks.slice(0, 4).map((c) => c.result)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(failedChecks(decoded)).toEqual(['nonce']);
    expect(decoded.checks.find((c) => c.name === 'nonce')?.detail).toBe('resource');
    expect(decoded.status).toBe('invalid');
  });

  it('context: a block the node does not know, one not finalized, and one after the pinned block', async () => {
    const unknown = await run({ blocks: {} });
    expect(failedChecks(unknown.decoded)).toEqual(['context']);
    expect(unknown.decoded.checks.find((c) => c.name === 'context')?.detail).toBe('unknown_block');
    expect(unknown.nodeReads.at(-1)).toMatchObject({ id: 'blockInfo' });
    const unfinal = await run({
      blocks: { [fx.contextBlock.hash]: { ...fx.contextBlock, finalized: false } },
    });
    expect(unfinal.decoded.checks.find((c) => c.name === 'context')?.detail).toBe('not_finalized');
    const later = await run(
      {},
      {
        pinned: {
          ...fx.pinned,
          slotTime: new Date(Date.parse(fx.contextBlock.slotTime) - 1000).toISOString(),
        },
      },
    );
    expect(later.decoded.checks.find((c) => c.name === 'context')?.detail).toBe('after_pinned');
    expect(later.decoded.checks.find((c) => c.name === 'freshness')?.result).toBe('skip');
  });

  it('freshness: the context block is older than the requirement allows, by the two slot times and nothing else', async () => {
    const age = Math.floor((Date.parse(fx.pinned.slotTime) - Date.parse(fx.contextBlock.slotTime)) / 1000);
    expect(age).toBeGreaterThan(60);
    const exact = await run({}, { requirement: { ...fx.requirement, maxAgeSeconds: age } });
    expect(exact.decoded.status).toBe('valid');
    const tight = await run({}, { requirement: { ...fx.requirement, maxAgeSeconds: age - 1 } });
    expect(failedChecks(tight.decoded)).toEqual(['freshness']);
    expect(tight.decoded.checks.find((c) => c.name === 'freshness')?.detail).toBe('too_old');
  });

  it('statements: a requirement the proven statements do not meet, each on its own', async () => {
    const older = await run(
      {},
      { requirement: { ...fx.requirement, statements: [{ type: 'minAge', years: 40 }] } },
    );
    expect(failedChecks(older.decoded)).toEqual(['statement:minAge']);
    expect(older.decoded.checks.find((c) => c.name === 'statement:minAge')?.detail).toBe('bound');
    const country = await run(
      {},
      { requirement: { ...fx.requirement, statements: [{ type: 'countryIn', countries: ['DE', 'FR'] }] } },
    );
    expect(failedChecks(country.decoded)).toEqual(['statement:countryIn']);
    // a pinned date after the document's lower bound: the document is no longer shown to be unexpired on that date
    const nextDay = new Date(Date.parse(fx.pinned.slotTime) + 2 * 86_400_000).toISOString();
    const expired = await run(
      {},
      {
        pinned: { ...fx.pinned, slotTime: nextDay },
        requirement: { ...fx.requirement, maxAgeSeconds: 2_592_000, statements: [{ type: 'idNotExpired' }] },
      },
    );
    expect(failedChecks(expired.decoded)).toEqual(['statement:idNotExpired']);
  });
});
