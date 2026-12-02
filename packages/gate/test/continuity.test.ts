// Gate tests for key rotation with continuity and for the owner mandate. The registry reads are the RECORDED ones for the
// demo agent; two signers standing behind that one agent are made by rewriting the recorded key bytes (see
// core/test/support/keyswap.ts), and mandate answers are constructed (core/test/support/mandate-reader.ts). So these tests
// show the gate's logic over recorded shapes. The live runs are the recorded evidence.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildMandate, type ReceiptV2 } from '@allegedly-autonomous/core';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';
import { compressedOf, signPaymentFor, swapKey } from '../../core/test/support/keyswap.js';
import { asciiHex, countingReads, withMandate } from '../../core/test/support/mandate-reader.js';
import { FilePinBook, runInScope, type PinBook, type PinRecord, type RequestScope } from '../src/index.js';
import { harness, hookContext, loadCase, recordedBlock, tempDir, type Harness } from './support.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});
const keep = async (h: Promise<Harness>): Promise<Harness> => {
  const made = await h;
  cleanups.push(() => made.cleanup());
  return made;
};

const c = loadCase('accountable');
// the compressed key the recordings were made for, and the owner and agent behind it
const ORIGINAL = '027982a89ff691861f96953c250fb81720b31c4ffca6bd6f4bab872e2c1169e7c2';
const OWNER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const OTHER_OWNER = '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann';
const STRANGER = '0x2222222222222222222222222222222222222222';
const SLOT = Math.floor(Date.parse(recordedBlock(c).slotTime) / 1000);

const oldKey = privateKeyToAccount(generatePrivateKey());
const newKey = privateKeyToAccount(generatePrivateKey());
const callsOf = (account: typeof oldKey) => swapKey(c.calls, ORIGINAL, compressedOf(account));
// both signers resolve to the same agent: one reader holds the recordings of both
const bothKeys = (): RecordedChainReader => new RecordedChainReader([...callsOf(oldKey), ...callsOf(newKey)]);

const hooks = async (account: typeof oldKey, nonceByte: number) => ({
  paymentPayload: await signPaymentFor(account, c.requirements, c.nowUnix, nonceByte),
  requirements: c.requirements,
});

async function pay(
  h: Harness,
  account: typeof oldKey,
  nonceByte: number,
): Promise<{ out: unknown; receipt: ReceiptV2 | undefined }> {
  const scope: RequestScope = {};
  const out = await runInScope(scope, async () => h.gate.beforeVerify(await hooks(account, nonceByte)));
  const items = await h.store.list({ limit: 100 });
  const found = items.find((i) => i.receipt.id === scope.receiptId)?.receipt as ReceiptV2 | undefined;
  return { out, receipt: found };
}

class MemoryBook implements PinBook {
  readonly pins = new Map<string, PinRecord>();
  get = (payer: string) => this.pins.get(payer.toLowerCase());
  byToken(token: string) {
    let best: { signer: string; record: PinRecord } | undefined;
    for (const [signer, record] of this.pins)
      if (record.token === token && (best === undefined || record.updatedUnix > best.record.updatedUnix))
        best = { signer, record };
    return best;
  }
  put = (payer: string, record: PinRecord) => (this.pins.set(payer.toLowerCase(), record), Promise.resolve());
}

describe('key rotation with continuity', () => {
  it('a new signer on an agent an earlier signer was pinned to continues that relationship, and inherits its pin record', async () => {
    const book = await FilePinBook.open(join(tempDir().dir, 'pins.json'));
    const h = await keep(harness(c, { reader: bothKeys(), tofu: { book } }));
    const first = await pay(h, oldKey, 1);
    expect(first.out).toBeUndefined();
    expect(first.receipt?.body.pin).toEqual({ result: 'none' });
    const oldPin = book.get(oldKey.address)!;
    expect(oldPin.owner).toBe(OWNER);

    const second = await pay(h, newKey, 2);
    expect(second.out).toBeUndefined();
    expect(second.receipt?.body.pin).toEqual({
      result: 'continued',
      previousSigner: oldKey.address.toLowerCase(),
    });
    expect(second.receipt?.body.policy.pin).toMatchObject({
      expectedOwner: OWNER,
      continuedFrom: oldKey.address.toLowerCase(),
    });
    const newPin = book.get(newKey.address)!;
    // the relationship is the old one: first receipt and first seen are kept, only the update time moves
    expect(newPin.firstReceiptId).toBe(oldPin.firstReceiptId);
    expect(newPin.firstSeenUnix).toBe(oldPin.firstSeenUnix);
    expect(newPin.owner).toBe(OWNER);
    expect(newPin.token).toBe(oldPin.token);
  });

  it('the old signer keeps its own pin, and a later payment by it is an ordinary match, not a continuation', async () => {
    const book = await FilePinBook.open(join(tempDir().dir, 'pins.json'));
    const h = await keep(harness(c, { reader: bothKeys(), tofu: { book } }));
    await pay(h, oldKey, 1);
    await pay(h, newKey, 2);
    const again = await pay(h, oldKey, 3);
    expect(again.out).toBeUndefined();
    expect(again.receipt?.body.pin.result).toBe('pass');
    const newAgain = await pay(h, newKey, 4);
    expect(newAgain.receipt?.body.pin.result).toBe('pass');
  });

  it('continuity never crosses owners: a token pinned to another owner refuses pin_mismatch, and no pin is written', async () => {
    const h0 = await keep(harness(c, { reader: bothKeys(), tofu: { book: new MemoryBook() } }));
    const probe = await pay(h0, oldKey, 1);
    const token = probe.receipt!.body.decoded!.selected!.tokenId;

    const book = new MemoryBook();
    // an earlier signer was pinned on this token for a different owner than the agent has now
    book.pins.set(oldKey.address.toLowerCase(), {
      owner: OTHER_OWNER,
      token,
      firstReceiptId: 'a'.repeat(64),
      firstSeenUnix: 5,
      updatedUnix: 5,
    });
    const h = await keep(harness(c, { reader: bothKeys(), tofu: { book } }));
    const out = await pay(h, newKey, 2);
    expect(out.out).toMatchObject({ abort: true, reason: 'aa_not_accountable:pin_mismatch:owner' });
    expect(out.receipt?.body.pin.result).toBe('fail');
    expect(book.get(newKey.address)).toBeUndefined();
  });

  it('a signer with a pin of its own is never treated as continued, even when it holds another token pin', async () => {
    const book = new MemoryBook();
    const h0 = await keep(harness(c, { reader: bothKeys(), tofu: { book } }));
    const a = await pay(h0, oldKey, 1);
    const token = a.receipt!.body.decoded!.selected!.tokenId;
    // the new signer already has a pin, for another owner: continuity is not asked, the pin decides
    book.pins.set(newKey.address.toLowerCase(), {
      owner: OTHER_OWNER,
      token,
      firstReceiptId: 'b'.repeat(64),
      firstSeenUnix: 9,
      updatedUnix: 9,
    });
    const out = await pay(h0, newKey, 2);
    expect(out.out).toMatchObject({ abort: true, reason: 'aa_not_accountable:pin_mismatch:owner' });
    expect(out.receipt?.body.pin.result).toBe('fail');
  });

  it('inherits the previous record only if it still names the owner: a record that changed under it is not inherited', async () => {
    const book = new MemoryBook();
    const warm = await keep(harness(c, { reader: bothKeys(), tofu: { book } }));
    const first = await pay(warm, oldKey, 1);
    const token = first.receipt!.body.decoded!.selected!.tokenId;
    // after the continuity lookup, the previous signer's record is replaced by one for another owner, as a second writer
    // could do between the lookup and the recording
    let looked = false;
    const racing: PinBook = {
      get: (payer) => {
        const real = book.get(payer);
        return looked && payer.toLowerCase() === oldKey.address.toLowerCase() && real !== undefined
          ? { ...real, owner: OTHER_OWNER, token }
          : real;
      },
      byToken: (t) => ((looked = true), book.byToken(t)),
      put: (payer, record) => book.put(payer, record),
    };
    const h = await keep(harness(c, { reader: bothKeys(), tofu: { book: racing } }));
    const second = await pay(h, newKey, 2);
    expect(second.receipt?.body.pin.result).toBe('continued');
    const recorded = book.get(newKey.address)!;
    // it was continued, but the record it would inherit no longer names the owner, so it starts its own record
    expect(recorded.firstReceiptId).toBe(second.receipt!.id);
    expect(recorded.firstReceiptId).not.toBe(book.get(oldKey.address)!.firstReceiptId);
  });

  it('a static pin wins over continuity, both ways', async () => {
    const book = new MemoryBook();
    const warm = await keep(harness(c, { reader: bothKeys(), tofu: { book } }));
    await pay(warm, oldKey, 1);
    const wrong = await keep(
      harness(c, {
        reader: bothKeys(),
        tofu: { book },
        staticPins: { [newKey.address.toLowerCase()]: { expectedOwner: OTHER_OWNER } },
      }),
    );
    const refused = await pay(wrong, newKey, 2);
    expect(refused.out).toMatchObject({ abort: true, reason: 'aa_not_accountable:pin_mismatch:owner' });
    const right = await keep(
      harness(c, {
        reader: bothKeys(),
        tofu: { book },
        staticPins: { [newKey.address.toLowerCase()]: { expectedOwner: OWNER } },
      }),
    );
    const accepted = await pay(right, newKey, 3);
    expect(accepted.out).toBeUndefined();
    expect(accepted.receipt?.body.pin.result).not.toBe('continued');
  });

  it('without a pin book there is no continuity: a new signer is simply new', async () => {
    const h = await keep(harness(c, { reader: bothKeys() }));
    const out = await pay(h, newKey, 1);
    expect(out.out).toBeUndefined();
    expect(out.receipt?.body.pin.result).not.toBe('continued');
  });

  it('a rotated key whose old binding is revoked is refused key_revoked, and continuity does not rescue it', async () => {
    const revoked = loadCase('key-revoked');
    const book = new MemoryBook();
    const h = await keep(
      harness(revoked, { reader: new RecordedChainReader(revoked.calls), tofu: { book } }),
    );
    const out = await h.gate.beforeVerify(hookContext(revoked));
    expect(out).toMatchObject({ abort: true, reason: 'aa_not_accountable:key_revoked' });
    expect(book.pins.size).toBe(0);
  });
});

describe('the pin book index by agent token', () => {
  const rec = (token: string, updatedUnix: number, owner = OWNER): PinRecord => ({
    owner,
    token,
    firstReceiptId: 'c'.repeat(64),
    firstSeenUnix: 1,
    updatedUnix,
  });
  const A = `0x${'a'.repeat(40)}`;
  const B = `0x${'b'.repeat(40)}`;

  it('returns the most recently updated signer of a token, and survives a reopen', async () => {
    const path = join(tempDir().dir, 'pins.json');
    const book = await FilePinBook.open(path);
    await book.put(A, rec('0101010101010101', 10));
    await book.put(B, rec('0101010101010101', 20));
    expect(book.byToken('0101010101010101')?.signer).toBe(B);
    expect(book.byToken('0202020202020202')).toBeUndefined();
    const reopened = await FilePinBook.open(path);
    expect(reopened.byToken('0101010101010101')?.signer).toBe(B);
    expect(reopened.byToken('0101010101010101')?.record.updatedUnix).toBe(20);
  });

  it('does not return a signer whose pin has since moved to another token', async () => {
    const book = await FilePinBook.open(join(tempDir().dir, 'pins.json'));
    await book.put(A, rec('0101010101010101', 10));
    await book.put(A, rec('0202020202020202', 11));
    expect(book.byToken('0101010101010101')).toBeUndefined();
    expect(book.byToken('0202020202020202')?.signer).toBe(A);
  });
});

describe('the owner mandate at the gate', () => {
  const mandate = (over: Partial<Parameters<typeof buildMandate>[0]> = {}): string =>
    asciiHex(
      buildMandate({
        owner: OWNER,
        net: 'eip155:84532',
        asset: c.requirements.asset,
        max: 20000,
        payees: [c.requirements.payTo],
        exp: SLOT + 3600,
        ...over,
      }),
    );
  const run = async (valueHex: string | null, mandatePolicy: 'off' | 'enforce' | 'require') => {
    const h = await keep(
      harness(c, {
        reader: withMandate(new RecordedChainReader(c.calls), valueHex),
        policy: { ...c.policy, mandate: mandatePolicy },
      }),
    );
    const scope: RequestScope = {};
    const out = await runInScope(scope, () => h.gate.beforeVerify(hookContext(c)));
    const receipt = (await h.store.list({ limit: 10 })).find((i) => i.receipt.id === scope.receiptId)
      ?.receipt as ReceiptV2 | undefined;
    return { out, receipt };
  };

  it('is off by default: nothing is read, whatever is stored', async () => {
    const { reader, invoked } = countingReads(
      withMandate(new RecordedChainReader(c.calls), mandate({ max: 1 })),
    );
    const h = await keep(harness(c, { reader }));
    expect(await h.gate.beforeVerify(hookContext(c))).toBeUndefined();
    expect(invoked).not.toContain('getMetadata');
  });

  it('enforce: absent is accepted, a mandate the payment fits is accepted, one it exceeds is refused with the field', async () => {
    expect((await run(null, 'enforce')).out).toBeUndefined();
    expect((await run(mandate(), 'enforce')).out).toBeUndefined();
    const over = await run(mandate({ max: 9999 }), 'enforce');
    expect(over.out).toMatchObject({ abort: true, reason: 'aa_not_accountable:mandate_violation:max' });
    expect(over.receipt?.body.verdict).toEqual({
      decision: 'refuse',
      reason: 'mandate_violation',
      detail: { field: 'max' },
    });
    expect((await run(mandate({ payees: [STRANGER] }), 'enforce')).out).toMatchObject({
      reason: 'aa_not_accountable:mandate_violation:payee',
    });
    expect((await run(mandate({ exp: SLOT }), 'enforce')).out).toMatchObject({
      reason: 'aa_not_accountable:mandate_violation:expired',
    });
    expect((await run(asciiHex('nonsense'), 'enforce')).out).toMatchObject({
      reason: 'aa_not_accountable:mandate_violation:malformed',
    });
  });

  it('enforce: a mandate that names another owner is stale: recorded, accepted, not enforced', async () => {
    const stale = await run(mandate({ owner: OTHER_OWNER, max: 1 }), 'enforce');
    expect(stale.out).toBeUndefined();
    expect(stale.receipt?.body.decoded?.mandate?.status).toBe('stale');
  });

  it('require: absent and stale refuse mandate_required', async () => {
    expect((await run(null, 'require')).out).toMatchObject({ reason: 'aa_not_accountable:mandate_required' });
    expect((await run(mandate({ owner: OTHER_OWNER }), 'require')).out).toMatchObject({
      reason: 'aa_not_accountable:mandate_required',
    });
    expect((await run(mandate(), 'require')).out).toBeUndefined();
  });

  it('a refusal for a mandate violation is not settled: the verify hook aborts before any facilitator call', async () => {
    const r = await run(mandate({ max: 1 }), 'enforce');
    expect(r.out).toMatchObject({ abort: true });
  });

  it('rejects a policy.mandate that is not off, enforce or require', async () => {
    await expect(
      harness(c, { policy: { ...c.policy, mandate: 'always' as unknown as 'off' } }),
    ).rejects.toThrow('policy.mandate');
  });
});
