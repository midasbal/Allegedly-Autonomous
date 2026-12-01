import { describe, expect, it } from 'vitest';
import { GrpcWebChainReader } from '../src/chain/grpc-web-reader.js';
import { DEFAULT_POLICY } from '../src/policy.js';
import { finalizeReceipt } from '../src/receipt.js';
import { resolve } from '../src/resolver.js';
import type { Policy } from '../src/types.js';
import { loadRecordedCase, loadRecordedCases, type RecordedCase } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';
import { NOW, REQUIREMENTS, newAccount, signedPayment } from './support/payments.js';
import { schemaErrors } from './support/schema.js';

// Every case below was RECORDED from the live Concordium testnet (scripts/record-fixtures.ts). The resolver runs
// unchanged; only the node is replaced by the recorded responses.
const cases = loadRecordedCases();

function run(c: RecordedCase, over: { policy?: Policy; calls?: RecordedCall[] } = {}) {
  return resolve({
    paymentPayload: c.paymentPayload,
    requirements: c.requirements,
    policy: over.policy ?? c.policy,
    reader: new RecordedChainReader(over.calls ?? c.calls),
    nowUnix: c.nowUnix,
  });
}

describe('resolver against recorded real chain responses', () => {
  it('covers every reason that needs the chain', () => {
    const reasons = new Set(cases.map((c) => c.expectReason));
    expect(reasons).toEqual(
      new Set([
        'accountable',
        'key_not_bound',
        'key_revoked',
        'key_bound_no_active_agent',
        'owner_mismatch',
        'pin_mismatch',
      ]),
    );
  });

  describe.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    it('gives the recorded live verdict', async () => {
      const { verdict, body } = await run(c);
      expect(verdict.reason).toBe(c.expectReason);
      expect(verdict.decision).toBe(c.expectReason === 'accountable' ? 'accept' : 'refuse');
      if (c.expectContext) expect(body.context?.classification).toBe(c.expectContext);
      else expect(body.context).toBeUndefined();
    });

    it('pins every read to one finalized block and records the module and bytes of each', async () => {
      const { body } = await run(c);
      expect(body.chain).not.toBeNull();
      expect(body.chain!.network).toBe(`ccd:${body.chain!.genesisHash.slice(0, 32)}`);
      expect(body.reads.length).toBe(c.expectContext || c.name === 'pin-mismatch-token' ? 3 : 2);
      for (const read of body.reads) {
        expect(read.moduleRef).toMatch(/^[0-9a-f]{64}$/);
        expect(read.parameterHex).toMatch(/^([0-9a-f]{2})+$/);
        expect(read.returnHex).toMatch(/^([0-9a-f]{2})*$/);
      }
      expect(body.binding).toEqual({ namespace: 'eip155', keyType: 'secp256k1-compressed' });
    });

    it('produces a receipt that is valid under the JSON Schema', async () => {
      const { body } = await run(c);
      const receipt = await finalizeReceipt(body);
      expect(schemaErrors(receipt)).toEqual([]);
    });
  });

  it('the accountable case records matching owners and the agent token', async () => {
    const { body } = await run(loadRecordedCase('accountable'));
    expect(body.decoded?.keyStatus).toBe('Active');
    expect(body.decoded?.agentStatus).toBe('Active');
    expect(body.decoded?.keyOwner).toBe(body.decoded?.agentOwner);
    expect(body.decoded?.tokenId).toMatch(/^[0-9a-f]{16}$/);
  });

  it('the owner_mismatch case records two different owners', async () => {
    const { body } = await run(loadRecordedCase('owner-mismatch'));
    expect(body.decoded?.keyOwner).not.toBe(body.decoded?.agentOwner);
  });

  it('applies a pin on top of the recorded accountable state', async () => {
    const c = loadRecordedCase('accountable');
    const decoded = (await run(c)).body.decoded!;
    const pass = await run(c, {
      policy: { ...c.policy, pin: { expectedOwner: decoded.keyOwner!, expectedToken: decoded.tokenId! } },
    });
    expect(pass.verdict.reason).toBe('accountable');
    expect(pass.body.pin).toEqual({ result: 'pass' });
    const fail = await run(c, {
      policy: { ...c.policy, pin: { expectedOwner: '3aazMFk2EmNPwzjhPtwKB4vzdAPCD1ygFYpaetn7RQB1z8ohFs' } },
    });
    expect(fail.verdict.reason).toBe('pin_mismatch');
    expect(fail.body.pin).toMatchObject({ result: 'fail', field: 'owner', got: decoded.keyOwner });
  });

  it('a context read that cannot be made leaves the verdict unchanged and records no context', async () => {
    const c = loadRecordedCase('unlinked-key');
    const { verdict, body } = await run(c, {
      policy: { ...c.policy, pin: { expectedToken: 'ffffffffffffffff' } },
    });
    expect(verdict.reason).toBe('key_bound_no_active_agent');
    expect(body.context).toBeUndefined();
  });

  it('records the recorder address inside the hashed body', async () => {
    const c = loadRecordedCase('accountable');
    const { body } = await resolve({
      paymentPayload: c.paymentPayload,
      requirements: c.requirements,
      policy: c.policy,
      reader: new RecordedChainReader(c.calls),
      nowUnix: c.nowUnix,
      recorder: { address: c.recorderAddress },
    });
    expect(body.recorder).toEqual({ address: c.recorderAddress });
  });
});

describe('payment-level refusals never touch the chain', () => {
  const untouched = () => new RecordedChainReader([]); // any call would fail closed and change the verdict

  it('an expired payment is refused by a pre-check', async () => {
    const p = await signedPayment();
    const { verdict, body } = await resolve({
      paymentPayload: p.paymentPayload,
      requirements: REQUIREMENTS,
      reader: untouched(),
      nowUnix: NOW + 3600,
    });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'precheck_failed', detail: 'expired' });
    expect(body.chain).toBeNull();
    expect(body.reads).toEqual([]);
    expect(schemaErrors(await finalizeReceipt(body))).toEqual([]);
  });

  it('a permit2 payload is refused as unsupported', async () => {
    const payload = {
      x402Version: 2,
      accepted: REQUIREMENTS,
      payload: { permit2Authorization: {}, signature: '0x00' },
    };
    const { verdict } = await resolve({
      paymentPayload: payload,
      requirements: REQUIREMENTS,
      reader: untouched(),
      nowUnix: NOW,
    });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'unsupported_signature', detail: 'permit2' });
  });

  it('a payment signed by someone else is refused as a signature mismatch, with the recovered key recorded', async () => {
    const p = await signedPayment();
    const forged = structuredClone(p.paymentPayload);
    forged.payload.authorization.from = newAccount().address;
    const { verdict, body } = await resolve({
      paymentPayload: forged,
      requirements: REQUIREMENTS,
      reader: untouched(),
      nowUnix: NOW,
    });
    expect(verdict.reason).toBe('signature_mismatch');
    // the digest covers `from`, so recovery yields some other key; the receipt records it next to the claimed payer
    expect(body.recovered).not.toBeNull();
    expect(body.recovered!.address.toLowerCase()).not.toBe(forged.payload.authorization.from.toLowerCase());
    expect(body.chain).toBeNull();
  });

  it('a policy that does not allow the payment network refuses before anything else', async () => {
    const p = await signedPayment();
    const { verdict } = await resolve({
      paymentPayload: p.paymentPayload,
      requirements: REQUIREMENTS,
      policy: { ...DEFAULT_POLICY, allowedNetworks: ['eip155:8453'] },
      reader: untouched(),
      nowUnix: NOW,
    });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'precheck_failed', detail: 'network_not_allowed' });
  });
});

describe('chain failures fail closed', () => {
  const accountable = loadRecordedCase('accountable');

  it('refuses when the node is unreachable (a real connection failure, not a stand-in)', async () => {
    const reader = new GrpcWebChainReader({
      baseUrl: 'http://127.0.0.1',
      port: 9,
      pacing: { minGapMs: 0, maxRetries: 0 },
    });
    const { verdict, body } = await resolve({
      paymentPayload: accountable.paymentPayload,
      requirements: accountable.requirements,
      policy: accountable.policy,
      reader,
      nowUnix: accountable.nowUnix,
    });
    expect(verdict.decision).toBe('refuse');
    expect(verdict.reason).toBe('chain_read_failed');
    expect(body.chain).toBeNull();
  });

  it('refuses when a recorded read is missing', async () => {
    const calls = accountable.calls.filter((c) => c.method !== 'invoke');
    const { verdict } = await run(accountable, { calls });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'chain_read_failed', detail: 'block_unavailable' });
  });

  it('refuses when the reader returns a block that is not finalized (variant of a recorded response)', async () => {
    const calls = structuredClone(accountable.calls);
    const finalized = calls.find((c) => c.method === 'finalizedBlock')!;
    (finalized.result as { finalized: boolean }).finalized = false;
    const { verdict } = await run(accountable, { calls });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'chain_read_failed', detail: 'block_unavailable' });
  });

  it('refuses when a return value has an unexpected shape (variant of a recorded response)', async () => {
    const calls = structuredClone(accountable.calls);
    const decode = calls.find(
      (c) => c.method === 'decodeReturn' && (c.args as { entrypoint: string }).entrypoint === 'ownerOfKey',
    )!;
    decode.result = { Maybe: [] };
    const { verdict } = await run(accountable, { calls });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'chain_read_failed', detail: 'unexpected_shape' });
  });
});
