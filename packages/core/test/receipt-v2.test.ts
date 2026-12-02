import { describe, expect, it } from 'vitest';
import {
  RECORDER_MESSAGE_PREFIX,
  RECORDER_MESSAGE_PREFIX_V2,
  finalizeReceiptV2,
  receiptId,
  recorderFromAccount,
  recorderMessage,
  verifyRecorderSignature,
} from '../src/receipt.js';
import { validateReceipt, validateReceiptV2 } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import { DEFAULT_POLICY, parsePolicy, parsePolicyV2, policyHash } from '../src/policy.js';
import { effectivePolicy, resolveV2 } from '../src/resolver-v2.js';
import {
  LEGACY_NAMESPACE,
  defaultAcceptNamespaces,
  evmChainId,
  isNamespace,
  namespaceForChain,
  parseAcceptNamespaces,
} from '../src/namespaces.js';
import type { ReceiptBodyV2, ReceiptV2 } from '../src/types-v2.js';
import {
  loadNamespaceCase,
  loadRecordedCase,
  loadRecordedCases,
  type RecordedCase,
} from './support/fixtures.js';
import { receiptFor } from './support/receipts.js';
import { receiptV2For, recorderAccount } from './support/receipts-v2.js';
import { RecordedChainReader } from './support/recorded-reader.js';
import { schemaErrors, schemaErrorsV1, schemaErrorsV2 } from './support/schema.js';

const recorder = recorderFromAccount(recorderAccount);
const legacyOnly = (c: RecordedCase) => ({ ...c.policy, acceptNamespaces: [LEGACY_NAMESPACE] });

/** Recomputes the id and the recorder signature of a body that a test has changed. */
const reseal = (body: ReceiptBodyV2): Promise<ReceiptV2> => finalizeReceiptV2(body, { recorder });
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const failed = (report: { checks: { name: string; result: string }[] }): string[] =>
  report.checks.filter((c) => c.result === 'fail').map((c) => c.name);
const offline = (c: { calls: RecordedCase['calls'] }) => ({
  reader: new RecordedChainReader(c.calls),
  recorderAccountability: false,
});

describe('namespaces', () => {
  it.each([
    ['eip155', true],
    ['eip155:84532', true],
    ['eip155:01', false],
    ['eip155:', false],
    ['ethereum', false],
    ['solana:mainnet', false],
  ])('isNamespace(%j) is %s', (value, ok) => expect(isNamespace(value)).toBe(ok));

  it('the default accepted list is the payment chain, then the legacy namespace', () => {
    expect(defaultAcceptNamespaces('eip155:84532')).toEqual(['eip155:84532', 'eip155']);
    expect(defaultAcceptNamespaces('eip155:8453')).toEqual(['eip155:8453', 'eip155']);
    expect(defaultAcceptNamespaces('ccd:4221332d34e1694168c2a0c0b3fd0f27')).toEqual(['eip155']);
    expect(evmChainId('eip155:84532')).toBe('84532');
    expect(evmChainId('eip155')).toBeNull();
    expect(namespaceForChain('84532')).toBe('eip155:84532');
    expect(() => namespaceForChain('084532')).toThrow();
  });

  it('a list is validated: 1 to 6 distinct namespaces of the eip155 family', () => {
    expect(parseAcceptNamespaces(['eip155:84532', 'eip155', 'eip155:1'])).toEqual([
      'eip155:84532',
      'eip155',
      'eip155:1',
    ]);
    for (const bad of [
      [],
      'eip155',
      ['eip155', 'eip155'],
      ['solana:mainnet'],
      [1],
      ['eip155:1', 'eip155:2', 'eip155:3', 'eip155:4', 'eip155:5', 'eip155:6', 'eip155:7'],
    ])
      expect(() => parseAcceptNamespaces(bad)).toThrow();
  });

  it('a policy carries acceptNamespaces only through parsePolicyV2: v1 stays exact', () => {
    const policy = { ...DEFAULT_POLICY, acceptNamespaces: ['eip155:84532', 'eip155'] };
    expect(parsePolicyV2(policy)).toEqual(policy);
    expect(() => parsePolicy(policy)).toThrow('unknown property acceptNamespaces');
    expect(() => parsePolicyV2(DEFAULT_POLICY, { requireAcceptNamespaces: true })).toThrow('required');
    expect(() => parsePolicyV2({ ...DEFAULT_POLICY, acceptNamespaces: ['nope'] })).toThrow();
    expect(effectivePolicy(DEFAULT_POLICY, 'eip155:84532').acceptNamespaces).toEqual([
      'eip155:84532',
      'eip155',
    ]);
    expect(
      effectivePolicy({ ...DEFAULT_POLICY, acceptNamespaces: ['eip155'] }, 'eip155:84532').acceptNamespaces,
    ).toEqual(['eip155']);
  });
});

describe('every v1 recorded case, resolved by the v2 resolver over the legacy namespace', () => {
  // The recorded cases hold reads under the bare namespace only, so v2 is asked to accept just that namespace. The
  // verdicts must be exactly the ones v1 recorded.
  describe.each(loadRecordedCases().map((c) => [c.name, c] as const))('%s', (_name, c) => {
    it('gives the verdict v1 gave, and a receipt that validates, replays offline and is signed under the v2 prefix', async () => {
      const receipt = await receiptV2For(c, { policy: legacyOnly(c) });
      expect(receipt.v).toBe('2');
      expect(receipt.body.verdict.reason).toBe(c.expectReason);
      expect(receipt.body.binding).toMatchObject({
        keyType: 'secp256k1-compressed',
        accepted: [LEGACY_NAMESPACE],
      });
      expect(receipt.body.reads.every((r) => r.kind === 'contract')).toBe(true);
      expect(validateReceipt(receipt)).toEqual([]);
      expect(schemaErrors(receipt)).toEqual([]);
      expect(await verifyRecorderSignature(receipt)).toMatchObject({ present: true, ok: true });
      const report = await replay(receipt, offline(c));
      expect(failed(report)).toEqual([]);
      expect(report.ok).toBe(true);
    });

    it('records the same payer and the same chain block as v1 does', async () => {
      const v1 = await receiptFor(c);
      const v2 = await receiptV2For(c, { policy: legacyOnly(c) });
      expect(
        v2.body.payer === null
          ? null
          : { publicKey: v2.body.payer.publicKey, address: v2.body.payer.address },
      ).toEqual(v1.body.recovered);
      expect(v2.body.chain).toEqual(v1.body.chain);
      expect(v2.body.pin).toEqual(v1.body.pin);
      expect(v2.body.context).toEqual(v1.body.context);
      expect(v2.body.reads.map((r) => r.parameterHex)).toEqual(v1.body.reads.map((r) => r.parameterHex));
      expect(v2.body.reads.map((r) => r.returnHex)).toEqual(v1.body.reads.map((r) => r.returnHex));
    });
  });
});

describe('the live binding conflict (throwaway key K, Stage 0 probe P1)', () => {
  const c = loadNamespaceCase('k-binding-conflict');

  it('is refused as binding_conflict, naming each namespace, owner and status, with the reads of both namespaces', async () => {
    const receipt = await receiptV2For(c);
    expect(receipt.body.verdict).toMatchObject({ decision: 'refuse', reason: 'binding_conflict' });
    const detail = (
      receipt.body.verdict as unknown as {
        detail: { records: { namespace: string; owner: string; status: string }[] };
      }
    ).detail;
    expect(detail.records.map((r) => [r.namespace, r.status])).toEqual([
      ['eip155:84532', 'Active'],
      ['eip155', 'Active'],
    ]);
    expect(new Set(detail.records.map((r) => r.owner)).size).toBe(2);
    expect(receipt.body.binding).toEqual({
      keyType: 'secp256k1-compressed',
      accepted: ['eip155:84532', 'eip155'],
      matched: null,
    });
    expect(receipt.body.policy.acceptNamespaces).toEqual(['eip155:84532', 'eip155']);
    expect(receipt.body.decoded?.selected).toBeNull();
    expect(receipt.body.decoded?.matches.map((m) => [m.namespace, m.keyStatus, m.agentStatus])).toEqual([
      ['eip155:84532', 'Active', 'Active'],
      ['eip155', 'Active', 'Active'],
    ]);
    // both namespaces, both reads, at the one pinned block
    expect(receipt.body.reads.map((r) => [r.id, r.namespace])).toEqual([
      ['ownerOfKey', 'eip155:84532'],
      ['agentByExternalReference', 'eip155:84532'],
      ['ownerOfKey', 'eip155'],
      ['agentByExternalReference', 'eip155'],
    ]);
    expect(new Set(receipt.body.reads.map((r) => r.parameterHex)).size).toBe(4);
    expect(receipt.body.chain?.block.hash).toBe(
      (c.calls.find((x) => x.method === 'finalizedBlock')!.result as { hash: string }).hash,
    );
  });

  it('is a valid v2 receipt, and it replays offline with every check passing, including that each namespace was read', async () => {
    const receipt = await receiptV2For(c);
    expect(validateReceipt(receipt)).toEqual([]);
    expect(schemaErrors(receipt)).toEqual([]);
    const report = await replay(receipt, offline(c));
    expect(failed(report)).toEqual([]);
    const byName = Object.fromEntries(report.checks.map((x) => [x.name, x.result]));
    expect(byName['reads.coverage']).toBe('pass');
    expect(byName['verdict.reevaluated']).toBe('pass');
    expect(byName['read.ownerOfKey[eip155:84532].return']).toBe('pass');
    expect(byName['read.agentByExternalReference[eip155].parameter']).toBe('pass');
    expect(byName['binding.accepted']).toBe('pass');
  });

  it('reads the same key in the same state whichever order the namespaces are listed, with the same verdict', async () => {
    const reversed = await receiptV2For(c, {
      policy: { ...c.policy, acceptNamespaces: ['eip155', 'eip155:84532'] },
    });
    expect(reversed.body.verdict).toMatchObject({ reason: 'binding_conflict' });
    expect(reversed.body.reads.map((r) => r.namespace)).toEqual([
      'eip155',
      'eip155',
      'eip155:84532',
      'eip155:84532',
    ]);
    expect(failed(await replay(reversed, offline(c)))).toEqual([]);
  });

  it('an owner pin does not turn a conflict into an accept: the conflict is reported first', async () => {
    const owner = (await receiptV2For(c)).body.decoded?.matches[1]?.keyOwner ?? '';
    const pinned = await receiptV2For(c, { policy: { ...c.policy, pin: { expectedOwner: owner } } });
    expect(pinned.body.verdict).toMatchObject({ reason: 'binding_conflict' });
    expect(pinned.body.pin).toEqual({ result: 'none' });
  });

  it('a single accepted namespace is not a conflict: the same key resolves under each one alone', async () => {
    const bare = await receiptV2For(c, { policy: { ...c.policy, acceptNamespaces: ['eip155'] } });
    const caip = await receiptV2For(c, { policy: { ...c.policy, acceptNamespaces: ['eip155:84532'] } });
    expect(bare.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(caip.body.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(bare.body.decoded?.selected?.keyOwner).not.toBe(caip.body.decoded?.selected?.keyOwner);
    expect(bare.body.binding.matched).toBe('eip155');
    expect(caip.body.binding.matched).toBe('eip155:84532');
  });

  it('refuses before any chain read when the payment itself is bad, with the accepted namespaces still recorded', async () => {
    const bad = clone(c.paymentPayload) as { payload: { signature: string } };
    bad.payload.signature = `0x${'00'.repeat(65)}`;
    const { body } = await resolveV2({
      paymentPayload: bad,
      requirements: c.requirements,
      reader: new RecordedChainReader([]),
      nowUnix: c.nowUnix,
    });
    expect(body.verdict.decision).toBe('refuse');
    expect(body.chain).toBeNull();
    expect(body.reads).toEqual([]);
    expect(body.binding).toEqual({
      keyType: 'secp256k1-compressed',
      accepted: ['eip155:84532', 'eip155'],
      matched: null,
    });
    expect(validateReceiptV2({ v: '2', id: receiptId(body), body })).toEqual([]);
  });

  it('a node that cannot answer refuses chain_read_failed and does not guess', async () => {
    const { body, verdict } = await resolveV2({
      paymentPayload: c.paymentPayload,
      requirements: c.requirements,
      reader: new RecordedChainReader([]),
      nowUnix: c.nowUnix,
    });
    expect(verdict).toMatchObject({ decision: 'refuse', reason: 'chain_read_failed' });
    expect(body.decoded).toBeNull();
  });
});

describe('replay of a v2 receipt notices what was changed', () => {
  const c = loadNamespaceCase('k-binding-conflict');

  it('a verdict that does not follow from the recorded reads', async () => {
    const base = await receiptV2For(c);
    const body = clone(base.body);
    body.verdict = { decision: 'accept', reason: 'accountable' };
    const report = await replay(await reseal(body), offline(c));
    expect(failed(report)).toContain('verdict.reevaluated');
  });

  it('a read for an accepted namespace that is missing', async () => {
    const body = clone((await receiptV2For(c)).body);
    body.reads = body.reads.filter((r) => !(r.namespace === 'eip155' && r.id === 'agentByExternalReference'));
    const report = await replay(await reseal(body), offline(c));
    expect(failed(report)).toEqual(['reads.coverage']);
  });

  it('a read that names another namespace than the one its bytes ask about', async () => {
    const body = clone((await receiptV2For(c)).body);
    const swap = body.reads.map((r) => (r.namespace === 'eip155' ? { ...r, namespace: 'eip155:1' } : r));
    body.reads = swap;
    const report = await replay(await reseal(body), offline(c));
    expect(failed(report).length).toBeGreaterThan(0);
  });

  it('a read aimed at another contract than the receipt names', async () => {
    const body = clone((await receiptV2For(c)).body);
    body.reads[0] = { ...body.reads[0]!, contract: { index: '99999', subindex: '0' } };
    const report = await replay(await reseal(body), offline(c));
    expect(failed(report)).toContain('read.ownerOfKey[eip155:84532].target');
  });

  it('a changed policy hash, a changed id, and a changed accepted list', async () => {
    const base = await receiptV2For(c);
    expect(failed(await replay({ ...base, id: 'f'.repeat(64) }, offline(c)))).toContain('receipt.id');
    const body = clone(base.body);
    body.policyHash = '0'.repeat(64);
    expect(failed(await replay(await reseal(body), offline(c)))).toContain('policy.hash');
    const swapped = clone(base.body);
    swapped.binding.accepted = ['eip155', 'eip155:84532'];
    const problems = validateReceiptV2(await reseal(swapped));
    expect(problems.join(' ')).toMatch(/policy order|must equal body.binding.accepted/);
  });

  it('a recorder signature made under the v1 prefix does not verify on a v2 receipt', async () => {
    const base = await receiptV2For(c);
    const v1Signature = await recorderAccount.signMessage({
      message: `${RECORDER_MESSAGE_PREFIX}${base.id}`,
    });
    const result = await verifyRecorderSignature({ ...base, recorderSignature: v1Signature });
    expect(result.ok).toBe(false);
    expect(recorderMessage(base.id, '2')).toBe(`${RECORDER_MESSAGE_PREFIX_V2}${base.id}`);
    expect(recorderMessage(base.id)).toBe(`${RECORDER_MESSAGE_PREFIX}${base.id}`);
  });

  it('a recorder signature made under the v2 prefix does not verify on a v1 receipt, and the v1 one still does', async () => {
    const v1 = await receiptFor(loadRecordedCase('accountable'));
    // control: the receipt as it was signed, under the v1 prefix, verifies
    expect(await verifyRecorderSignature(v1)).toMatchObject({ present: true, ok: true });
    const v2Signature = await recorderAccount.signMessage({
      message: `${RECORDER_MESSAGE_PREFIX_V2}${v1.id}`,
    });
    const moved = await verifyRecorderSignature({ ...v1, recorderSignature: v2Signature });
    expect(moved.ok).toBe(false);
  });

  it('a settlement addendum is checked against the authorization in the body', async () => {
    const base = await receiptV2For(c);
    const settled: ReceiptV2 = {
      ...base,
      settlement: { network: 'eip155:84532', transactionHash: `0x${'ab'.repeat(32)}` },
    };
    const seen: unknown[] = [];
    const report = await replay(settled, {
      ...offline(c),
      settlementChecker: async (_s, auth) => {
        seen.push(auth);
        return { ok: true, detail: 'confirmed' };
      },
    });
    expect(report.checks.find((x) => x.name === 'settlement')?.result).toBe('pass');
    expect(seen).toEqual([
      expect.objectContaining({
        from: (c.paymentPayload as { payload: { authorization: { from: string } } }).payload.authorization
          .from,
      }),
    ]);
  });
});

describe('read ids: a registered set, with unknown ones skipped, not failed', () => {
  const c = loadNamespaceCase('k-binding-conflict');
  const extraRead = (body: ReceiptBodyV2, id: string): ReceiptBodyV2 => {
    const copy = clone(body);
    copy.reads.push({ ...copy.reads[0]!, id, entrypoint: 'somethingNew', namespace: undefined as never });
    delete (copy.reads[copy.reads.length - 1] as { namespace?: string }).namespace;
    return copy;
  };

  it.each([
    ['an id from a later version', 'someFutureRead'],
    ['getMetadata, which is reserved', 'getMetadata'],
    ['getAgentWallet, which is reserved', 'getAgentWallet'],
    ['operatorOf, which is reserved', 'operatorOf'],
  ])('%s replays as skip and the receipt still passes', async (_name, id) => {
    const base = await receiptV2For(c);
    const receipt = await reseal(extraRead(base.body, id));
    expect(validateReceipt(receipt)).toEqual([]);
    expect(schemaErrors(receipt)).toEqual([]);
    const report = await replay(receipt, offline(c));
    expect(report.checks.find((x) => x.name === `read.${id}`)?.result).toBe('skip');
    expect(failed(report)).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('an id that is not an identifier is refused by the validator', async () => {
    const base = await receiptV2For(c);
    const body = extraRead(base.body, 'not an id!');
    expect(validateReceiptV2(await reseal(body)).join(' ')).toContain('body.reads[4].id is malformed');
  });
});

describe('the validator dispatches on v, and the two versions do not mix', () => {
  const recorded = loadRecordedCase('accountable');

  it('one body checked under both rule sets: each version accepts its own and rejects the other', async () => {
    const v1 = await receiptFor(recorded);
    const v2 = await receiptV2For(recorded, { policy: legacyOnly(recorded) });
    expect(validateReceipt(v1)).toEqual([]);
    expect(validateReceipt(v2)).toEqual([]);
    expect(schemaErrorsV1(v1)).toEqual([]);
    expect(schemaErrorsV2(v2)).toEqual([]);
    // a v1 body under a v2 envelope, and the reverse
    expect(validateReceipt({ ...v1, v: '2' }).length).toBeGreaterThan(0);
    expect(validateReceipt({ ...v2, v: '1' }).length).toBeGreaterThan(0);
    expect(schemaErrorsV2({ ...v1, v: '2' }).length).toBeGreaterThan(0);
    expect(schemaErrorsV1({ ...v2, v: '1' }).length).toBeGreaterThan(0);
    // an unknown version is refused, whatever else it holds
    expect(validateReceipt({ ...v2, v: '3' }).join(' ')).toContain('receipt.v');
  });

  it('replay follows the version: a v1 receipt is replayed by the v1 rules and a v2 receipt by the v2 rules', async () => {
    const v1 = await receiptFor(recorded);
    const v2 = await receiptV2For(recorded, { policy: legacyOnly(recorded) });
    const r1 = await replay(v1, offline(recorded));
    const r2 = await replay(v2, offline(recorded));
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r1.checks.some((x) => x.name === 'read.ownerOfKey.return')).toBe(true);
    expect(r2.checks.some((x) => x.name === 'read.ownerOfKey[eip155].return')).toBe(true);
    expect(r2.checks.some((x) => x.name === 'reads.coverage')).toBe(true);
    expect(r1.checks.some((x) => x.name === 'reads.coverage')).toBe(false);
  });

  it('the v2 id is still the SHA-256 of the canonical body, and it differs from the v1 id of the same resolution', async () => {
    const v1 = await receiptFor(recorded, { sign: false });
    const v2 = await receiptV2For(recorded, { sign: false, policy: legacyOnly(recorded) });
    expect(receiptId(v2.body)).toBe(v2.id);
    expect(v1.id).not.toBe(v2.id);
    expect(policyHash(v2.body.policy)).toBe(v2.body.policyHash);
  });

  it('a v2 receipt that names an unsupported payment kind, an extra property or a bad namespace is rejected', async () => {
    const base = await receiptV2For(recorded, { policy: legacyOnly(recorded) });
    const mutate = (change: (b: Record<string, any>) => void): string[] => {
      const copy = clone(base) as unknown as { body: Record<string, any> };
      change(copy.body);
      return validateReceiptV2(copy);
    };
    expect(mutate((b) => void (b['payment'].payloadKind = 'ccd-exact-sponsored-v1')).join(' ')).toContain(
      'payloadKind',
    );
    expect(mutate((b) => void (b['extra'] = 1)).join(' ')).toContain('unknown property');
    expect(mutate((b) => void (b['binding'].accepted = ['eip155:01'])).join(' ')).toContain(
      'not a namespace',
    );
    expect(mutate((b) => void (b['binding'].matched = 'eip155:1')).join(' ')).toContain('matched');
    expect(mutate((b) => void (b['payer'].kind = 'ccd-account')).join(' ')).toContain('payer.kind');
    expect(mutate((b) => void delete b['payer']).join(' ')).toContain('missing payer');
    expect(
      mutate((b) => void (b['verdict'] = { decision: 'refuse', reason: 'binding_conflict' })).join(' '),
    ).toContain('detail');
    expect(
      mutate((b) => void (b['policy'].acceptNamespaces = ['eip155', 'eip155:84532'])).join(' '),
    ).toContain('must equal body.binding.accepted');
  });
});
