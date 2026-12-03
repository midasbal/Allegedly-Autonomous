import { describe, expect, it } from 'vitest';
import {
  ATTESTATION_KEY,
  formatAnchor,
  presentationSha256,
  toWireRequirement,
  type AttestationRequirement,
} from '../src/attestation.js';
import { ACCOUNTABILITY_EXTENSION_KEY } from '../src/extension-key.js';
import { finalizeReceiptV2 } from '../src/receipt.js';
import { validateReceiptV2 } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import { resolveV2 } from '../src/resolver-v2.js';
import type { ReceiptBodyV2, ReceiptV2 } from '../src/types-v2.js';
import {
  loadAttestationFixture,
  loadWrongResourceFixture,
  withWorld,
  worldOf,
  type AttestationWorld,
} from './support/attestation-world.js';
import { loadNamespaceCase } from './support/fixtures.js';
import { RecordedChainReader } from './support/recorded-reader.js';
import { schemaErrorsV2 } from './support/schema.js';

// The whole resolution of an owner attestation, over the RECORDED registry reads of the demo agent (token 6b06..., owner 4AT18...)
// and the recorded real presentation made for exactly that token and owner. Only the node's answers about the attestation are
// constructed (see support/attestation-world.ts). The proof is verified by the real SDK in every test that reaches it.
const c = loadNamespaceCase('payer-migrated-now');
const fx = loadAttestationFixture();
const KEY = ACCOUNTABILITY_EXTENSION_KEY;
const REF = { sha256: fx.presentationSha256 };

const payloadWith = (ref: unknown | undefined): unknown =>
  ref === undefined
    ? c.paymentPayload
    : { ...(c.paymentPayload as object), extensions: { [KEY]: { attestation: ref } } };

interface Setup {
  mode?: 'record' | 'require';
  requirement?: AttestationRequirement;
  ref?: unknown | undefined;
  /** What the seller's store holds. Default: the recorded presentation under its own hash. */
  stored?: unknown | null;
  world?: Partial<AttestationWorld>;
  pin?: object;
}
const run = (s: Setup = {}) => {
  const world = worldOf(fx, s.world ?? {});
  const reader = withWorld(new RecordedChainReader(c.calls), world);
  const stored = s.stored === undefined ? fx.presentation : s.stored;
  return resolveV2({
    paymentPayload: payloadWith('ref' in s ? s.ref : REF),
    requirements: c.requirements,
    policy: {
      ...c.policy,
      ...(s.mode ? { attestation: s.mode, attestationRequirement: s.requirement ?? fx.requirement } : {}),
      ...(s.pin ? { pin: s.pin } : {}),
    },
    reader,
    presentations: (sha) => Promise.resolve(sha === fx.presentationSha256 ? stored : null),
    nowUnix: c.nowUnix,
  }).then((r) => ({ ...r, reader }));
};
const seal = (body: ReceiptBodyV2): Promise<ReceiptV2> => finalizeReceiptV2(body, {});
const sealWith = async (r: {
  body: ReceiptBodyV2;
  attachments?: ReceiptV2['attachments'];
}): Promise<ReceiptV2> => ({
  ...(await seal(r.body)),
  ...(r.attachments ? { attachments: r.attachments } : {}),
});
const offline = (world: Partial<AttestationWorld> = {}) => ({
  reader: withWorld(new RecordedChainReader(c.calls), worldOf(fx, world)),
  recorderAccountability: false,
});
const failed = (report: { checks: { name: string; result: string }[] }): string[] =>
  report.checks.filter((x) => x.result === 'fail').map((x) => x.name);

describe('policy.attestation off (the default)', () => {
  it('reads nothing, records nothing, and its policy and receipt are what they were before attestations', async () => {
    const { verdict, body, reader, attachments } = await run({ mode: undefined });
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(reader.calls).toEqual([]);
    expect(body.decoded?.attestation).toBeUndefined();
    expect(body.nodeReads).toBeUndefined();
    expect(body.policy.attestation).toBeUndefined();
    expect(body.policy.attestationRequirement).toBeUndefined();
    expect(attachments).toBeUndefined();
    expect(body.reads.map((r) => r.key)).toEqual(body.reads.map(() => undefined));
  });
});

describe('policy.attestation record', () => {
  it('a payment that names no presentation is accepted, and the absence is recorded with the anchor read', async () => {
    const { verdict, body, reader } = await run({ mode: 'record', ref: undefined });
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.decoded?.attestation).toEqual({
      status: 'absent',
      presentationSha256: null,
      statements: [],
      credential: null,
      contextBlock: null,
      checks: [],
    });
    expect(body.reads.filter((r) => r.id === 'getMetadata').map((r) => r.key)).toEqual([ATTESTATION_KEY]);
    expect(body.nodeReads).toBeUndefined();
    expect(reader.calls).toContain('getMetadata:aa/attestation');
    expect(reader.calls).not.toContain('accountByCredId');
    expect(body.policy).toMatchObject({
      attestation: 'record',
      attestationRequirement: toWireRequirement(fx.requirement),
    });
    expect(body.policy.attestationRequirement).toEqual({
      maxAgeSeconds: '7200',
      statements: [
        { type: 'minAge', years: '18' },
        { type: 'idNotExpired' },
        { type: 'countryIn', countries: ['DE', 'DK', 'FR'] },
      ],
    });
  });

  it('a failed attestation is accepted and recorded as failed', async () => {
    const { verdict, body } = await run({ mode: 'record', world: { anchor: formatAnchor('0'.repeat(64)) } });
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.decoded?.attestation?.status).toBe('invalid');
    expect(body.decoded?.attestation?.checks[0]).toEqual({
      name: 'hash',
      result: 'fail',
      detail: 'mismatch',
    });
  });

  it('a valid attestation is accepted, with everything the replay needs recorded', async () => {
    const { verdict, body, attachments } = await run({ mode: 'record' });
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.decoded?.attestation?.status).toBe('valid');
    expect(body.decoded?.attestation?.presentationSha256).toBe(fx.presentationSha256);
    expect(body.nodeReads?.map((r) => r.id)).toEqual([
      'accountByCredId',
      'cryptographicParameters',
      'blockInfo',
    ]);
    expect(attachments).toEqual({ attestationPresentation: fx.presentation });
  });
});

describe('policy.attestation require', () => {
  it('accepts a valid attestation', async () => {
    const { verdict, body } = await run({ mode: 'require' });
    expect(verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(body.decoded?.attestation?.status).toBe('valid');
  });

  it('refuses attestation_required when the payment names no presentation', async () => {
    const { verdict, body } = await run({ mode: 'require', ref: undefined });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'attestation_required' });
    expect(body.decoded?.attestation?.status).toBe('absent');
    expect(body.binding.matched).toBe('eip155:84532');
  });

  it('refuses attestation_required when the name has no upload behind it, or the store holds other bytes', async () => {
    expect((await run({ mode: 'require', stored: null })).verdict).toEqual({
      decision: 'refuse',
      reason: 'attestation_required',
    });
    // a stored value that does not hash to its name is never used
    expect((await run({ mode: 'require', stored: { other: 'bytes' } })).verdict).toEqual({
      decision: 'refuse',
      reason: 'attestation_required',
    });
  });

  it('refuses attestation_required for a payment that carries the presentation itself instead of its hash', async () => {
    const { verdict } = await run({ mode: 'require', ref: fx.presentation });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'attestation_required' });
  });

  it.each([
    ['hash', { anchor: formatAnchor('0'.repeat(64)) }, undefined],
    ['hash', { anchor: null }, undefined],
    ['proof', { account: null }, undefined],
    ['status', { account: { ...fx.account, validTo: '202001' } }, undefined],
    [
      'owner',
      { account: { ...fx.account, accountAddress: '3JZnAsLaXSXChyk8DzY9T2jn7v3nZrdzRaBMHACYFcENiiXann' } },
      undefined,
    ],
    ['context', { blocks: {} }, undefined],
    ['freshness', {}, { maxAgeSeconds: 60, statements: fx.requirement.statements }],
    [
      'statement:countryIn',
      {},
      { maxAgeSeconds: 7200, statements: [{ type: 'countryIn', countries: ['DE', 'FR'] }] },
    ],
    ['statement:minAge', {}, { maxAgeSeconds: 7200, statements: [{ type: 'minAge', years: 60 }] }],
  ] as const)('refuses attestation_invalid naming %s', async (check, world, requirement) => {
    const { verdict, body } = await run({
      mode: 'require',
      world: world as Partial<AttestationWorld>,
      ...(requirement ? { requirement: requirement as AttestationRequirement } : {}),
    });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'attestation_invalid', detail: check });
    expect(body.decoded?.attestation?.status).toBe('invalid');
  });

  it('refuses a real presentation with the right nonce and a wrong resource id: attestation_invalid on nonce, through the resolver', async () => {
    const wrong = loadWrongResourceFixture();
    const world = worldOf(fx, { anchor: formatAnchor(wrong.presentationSha256) });
    const { verdict, body } = await resolveV2({
      paymentPayload: payloadWith({ sha256: wrong.presentationSha256 }),
      requirements: c.requirements,
      policy: { ...c.policy, attestation: 'require', attestationRequirement: fx.requirement },
      reader: withWorld(new RecordedChainReader(c.calls), world),
      presentations: (sha) => Promise.resolve(sha === wrong.presentationSha256 ? wrong.presentation : null),
      nowUnix: c.nowUnix,
    });
    expect(verdict).toEqual({ decision: 'refuse', reason: 'attestation_invalid', detail: 'nonce' });
    expect(body.decoded?.attestation?.checks.find((x) => x.name === 'nonce')?.detail).toBe('resource');
  });

  it('is read only after everything else accepted: a refusal before it means no attestation is read', async () => {
    const { verdict, body, reader } = await run({ mode: 'require', pin: { expectedOwner: 'x'.repeat(50) } });
    expect(verdict).toMatchObject({ reason: 'pin_mismatch' });
    expect(reader.calls).toEqual([]);
    expect(body.decoded?.attestation).toBeUndefined();
  });
});

describe('the receipt of an attestation', () => {
  it('is valid by the TypeScript validator and by the JSON schema, in every status', async () => {
    for (const s of [
      { mode: 'record' as const },
      { mode: 'record' as const, ref: undefined },
      { mode: 'require' as const, ref: undefined },
      { mode: 'require' as const, world: { anchor: formatAnchor('0'.repeat(64)) } },
      { mode: 'require' as const, world: { blocks: {} } },
      { mode: 'require' as const, requirement: { maxAgeSeconds: 60, statements: fx.requirement.statements } },
    ]) {
      const r = await run(s);
      const receipt = await sealWith(r);
      expect(validateReceiptV2(receipt)).toEqual([]);
      expect(schemaErrorsV2(receipt)).toEqual([]);
    }
  });

  it('is rejected by the validator when it contradicts itself', async () => {
    const r = await run({ mode: 'require' });
    const body = JSON.parse(JSON.stringify(r.body)) as ReceiptBodyV2;
    body.decoded!.attestation!.checks[2]!.result = 'fail';
    expect(validateReceiptV2(await seal(body)).join(' ')).toContain('valid but a check did not pass');
    const noRequirement = JSON.parse(JSON.stringify(r.body)) as ReceiptBodyV2;
    delete (noRequirement.policy as { attestationRequirement?: unknown }).attestationRequirement;
    expect(validateReceiptV2(await seal(noRequirement)).length).toBeGreaterThan(0);
  });
});

/** Every JSON number found in a value, with its path. */
const numbersIn = (value: unknown, path = '$'): string[] =>
  typeof value === 'number'
    ? [path]
    : Array.isArray(value)
      ? value.flatMap((v, i) => numbersIn(v, `${path}[${i}]`))
      : typeof value === 'object' && value !== null
        ? Object.entries(value).flatMap(([k, v]) => numbersIn(v, `${path}.${k}`))
        : [];

describe('a receipt holds no JSON number', () => {
  it('in any status of an attestation: the requirement and the age are decimal strings, as every number in a receipt is', async () => {
    for (const s of [
      { mode: 'record' as const },
      { mode: 'require' as const, ref: undefined },
      { mode: 'require' as const, world: { anchor: formatAnchor('0'.repeat(64)) } },
      { mode: 'require' as const, requirement: { maxAgeSeconds: 60, statements: fx.requirement.statements } },
    ]) {
      const r = await run(s);
      expect(numbersIn(r.body)).toEqual([]);
    }
  });

  it('the validator and the schema refuse an integer where a decimal string belongs', async () => {
    const r = await run({ mode: 'require' });
    const mutate = async (change: (b: ReceiptBodyV2) => void): Promise<ReceiptV2> => {
      const body = JSON.parse(JSON.stringify(r.body)) as ReceiptBodyV2;
      change(body);
      return seal(body);
    };
    const cases: [string, (b: ReceiptBodyV2) => void][] = [
      [
        'ageSeconds',
        (b) => void ((b.decoded!.attestation!.contextBlock as { ageSeconds: unknown }).ageSeconds = 1800),
      ],
      [
        'maxAgeSeconds',
        (b) => void ((b.policy.attestationRequirement as { maxAgeSeconds: unknown }).maxAgeSeconds = 3600),
      ],
      [
        'years',
        (b) => void ((b.policy.attestationRequirement!.statements[0] as { years: unknown }).years = 18),
      ],
    ];
    for (const [name, change] of cases) {
      const receipt = await mutate(change);
      expect(validateReceiptV2(receipt).length, name).toBeGreaterThan(0);
      expect(schemaErrorsV2(receipt).length, name).toBeGreaterThan(0);
    }
  });
});

describe('replaying an attestation', () => {
  it('reproduces a valid one from the receipt, its attached presentation and the chain', async () => {
    const r = await run({ mode: 'require' });
    const report = await replay(await sealWith(r), offline());
    expect(failed(report)).toEqual([]);
    expect(report.checks.filter((x) => x.name.startsWith('nodeRead.')).map((x) => x.result)).toEqual([
      'pass',
      'pass',
      'pass',
    ]);
    expect(report.checks.find((x) => x.name === 'verdict.reevaluated')?.detail).toContain(
      'the attestation is valid',
    );
  });

  it.each([
    ['absent, recorded', { mode: 'record' as const, ref: undefined }],
    ['absent, refused', { mode: 'require' as const, ref: undefined }],
    [
      'invalid on the hash, refused',
      { mode: 'require' as const, world: { anchor: formatAnchor('0'.repeat(64)) } },
    ],
    [
      'invalid on freshness, refused',
      { mode: 'require' as const, requirement: { maxAgeSeconds: 60, statements: fx.requirement.statements } },
    ],
    [
      'invalid on a statement, accepted by record',
      {
        mode: 'record' as const,
        requirement: {
          maxAgeSeconds: 7200,
          statements: [{ type: 'minAge', years: 60 }],
        } satisfies AttestationRequirement,
      },
    ],
  ])('reproduces %s', async (_name, setup) => {
    const r = await run(setup as Setup);
    const world = ('world' in setup ? setup.world : {}) as Partial<AttestationWorld>;
    expect(failed(await replay(await sealWith(r), offline(world)))).toEqual([]);
  });

  it('a receipt shared without its presentation still replays, and says the proof was not re-checked', async () => {
    const r = await run({ mode: 'require' });
    const report = await replay(await seal(r.body), offline());
    expect(failed(report)).toEqual([]);
    expect(report.checks.find((x) => x.name === 'verdict.reevaluated')?.detail).toContain('not attached');
  });

  it('fails when the attached presentation is not the one that was hashed', async () => {
    const r = await run({ mode: 'require' });
    const forged = JSON.parse(JSON.stringify(fx.presentation)) as typeof fx.presentation;
    (forged['proof'] as { created: string }).created = '2026-01-01T00:00:00.000Z';
    const receipt = { ...(await seal(r.body)), attachments: { attestationPresentation: forged } };
    expect(failed(await replay(receipt, offline()))).toContain('verdict.reevaluated');
  });

  it('fails when a recorded node read hash is not what the node says', async () => {
    const r = await run({ mode: 'require' });
    const body = JSON.parse(JSON.stringify(r.body)) as ReceiptBodyV2;
    body.nodeReads![0]!.responseSha256 = '0'.repeat(64);
    expect(failed(await replay(await sealWith({ body, attachments: r.attachments }), offline()))).toContain(
      'nodeRead.accountByCredId',
    );
  });

  it('fails when the chain no longer says what the receipt recorded about the credential', async () => {
    const r = await run({ mode: 'require' });
    const report = await replay(
      await sealWith(r),
      offline({ account: { ...fx.account, validTo: '202001' } }),
    );
    expect(failed(report)).toContain('nodeRead.accountByCredId');
  });

  it('fails when the recorded verdict does not follow from the recorded attestation', async () => {
    const r = await run({ mode: 'require', ref: undefined });
    const body = JSON.parse(JSON.stringify(r.body)) as ReceiptBodyV2;
    body.verdict = { decision: 'accept', reason: 'accountable' };
    expect(failed(await replay(await sealWith({ body }), offline()))).toContain('verdict.reevaluated');
  });

  it('fails when the policy says attestation but the anchor was not read', async () => {
    const r = await run({ mode: 'require' });
    const body = JSON.parse(JSON.stringify(r.body)) as ReceiptBodyV2;
    body.reads = body.reads.filter((x) => x.key !== ATTESTATION_KEY);
    expect(failed(await replay(await sealWith({ body, attachments: r.attachments }), offline()))).toContain(
      'verdict.reevaluated',
    );
  });
});

describe('the presentation hash the anchor holds', () => {
  it('is the SHA-256 of the RFC 8785 canonical bytes of the recorded presentation', () => {
    expect(presentationSha256(fx.presentation)).toBe(fx.presentationSha256);
  });
});
