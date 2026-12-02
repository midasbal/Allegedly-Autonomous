import { AccountAddress } from '@concordium/web-sdk';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { announce, fuzz } from '../../core/test/support/fuzz.js';
import {
  BindingFormatError,
  buildBindingRequestFile,
  canonicalBindingMessage,
  checkBindingProof,
  parseBindingProofFile,
  parseBindingRequestFile,
  toBindingRequest,
  type BindingRequest,
} from '../src/index.js';

announce('binding fuzz');

const bytes = (n: number) => fc.uint8Array({ minLength: n, maxLength: n });
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const account = bytes(32).map((b) => AccountAddress.fromBuffer(b.slice().buffer).address);
const uint64 = fc.bigInt({ min: 0n, max: (1n << 64n) - 1n }).map(String);
const registry = fc.record({ index: uint64, subindex: uint64 });
const genesis = bytes(32).map(hex);
const chainId = fc.oneof(fc.constant('0'), fc.bigInt({ min: 1n, max: (1n << 64n) - 1n }).map(String));
const namespace = fc.oneof(
  fc.constant('eip155'),
  chainId.map((id) => `eip155:${id}`),
);
const publicKey = bytes(64).map((b) => Uint8Array.from([4, ...b]));

const request: fc.Arbitrary<Required<BindingRequest>> = fc.record({
  account,
  keyRegistry: registry,
  genesisHash: genesis,
  publicKey,
  namespace,
});

// ---------------------------------------------------------------------------------------------------------------------
// An independent decoder of the canonical layout, written from the layout in the code's own description (CIS-8): it is not
// the encoder run backwards, it reads fields by their stated sizes.

const textDecoder = new TextDecoder('utf-8', { fatal: true });
interface Decoded {
  prefix: string;
  account: Uint8Array;
  index: bigint;
  subindex: bigint;
  genesis: string;
  namespaceField: string;
  namespaceInKey: string;
  keyType: string;
  key: Uint8Array;
  scheme: string;
}
function decode(message: Uint8Array): Decoded {
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  let at = 0;
  const take = (n: number): Uint8Array => {
    if (at + n > message.length) throw new Error('truncated');
    const out = message.slice(at, at + n);
    at += n;
    return out;
  };
  const u32 = (): number => {
    const v = view.getUint32(at, true);
    at += 4;
    return v;
  };
  const u64 = (): bigint => {
    const v = view.getBigUint64(at, true);
    at += 8;
    return v;
  };
  const text = (): string => textDecoder.decode(take(u32()));
  const prefix = textDecoder.decode(take('CIS-8/v1/canonical'.length));
  const decoded: Decoded = {
    prefix,
    account: take(32),
    index: u64(),
    subindex: u64(),
    genesis: hex(take(32)),
    namespaceField: text(),
    namespaceInKey: text(),
    keyType: text(),
    key: take(u32()),
    scheme: text(),
  };
  if (at !== message.length) throw new Error('trailing bytes');
  return decoded;
}

describe('the binding canonical bytes', () => {
  it('round-trip: an independent decoder reads back every field of any valid request', () => {
    fc.assert(
      fc.property(request, (r) => {
        const d = decode(canonicalBindingMessage(r));
        expect(d.prefix).toBe('CIS-8/v1/canonical');
        expect(hex(d.account)).toBe(hex(AccountAddress.fromBase58(r.account).decodedAddress));
        expect(d.index.toString()).toBe(r.keyRegistry.index);
        expect(d.subindex.toString()).toBe(r.keyRegistry.subindex);
        expect(d.genesis).toBe(r.genesisHash);
        // the namespace is in the signed bytes twice: on its own and inside the key id
        expect(d.namespaceField).toBe(r.namespace);
        expect(d.namespaceInKey).toBe(r.namespace);
        expect(d.keyType).toBe('secp256k1-uncompressed');
        expect(hex(d.key)).toBe(hex(r.publicKey));
        expect(d.scheme).toBe('ethereum-personal-sign');
      }),
      fuzz(500),
    );
  });

  it('are deterministic: the same request always gives the same bytes', () => {
    fc.assert(
      fc.property(request, (r) => {
        expect(hex(canonicalBindingMessage(r))).toBe(hex(canonicalBindingMessage({ ...r })));
      }),
      fuzz(200),
    );
  });

  const changed = (
    r: Required<BindingRequest>,
    other: Required<BindingRequest>,
    field: keyof BindingRequest,
  ) => ({ ...r, [field]: other[field] }) as BindingRequest;
  const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

  it.each(['account', 'keyRegistry', 'genesisHash', 'namespace', 'publicKey'] as const)(
    'a different %s always gives different bytes',
    (field) => {
      fc.assert(
        fc.property(request, request, (a, b) => {
          fc.pre(!sameValue(a[field], b[field]));
          expect(hex(canonicalBindingMessage(changed(a, b, field)))).not.toBe(
            hex(canonicalBindingMessage(a)),
          );
        }),
        fuzz(300),
      );
    },
  );

  it('the index and the subindex of the registry are not interchangeable', () => {
    fc.assert(
      fc.property(request, (r) => {
        fc.pre(r.keyRegistry.index !== r.keyRegistry.subindex);
        const swapped = {
          ...r,
          keyRegistry: { index: r.keyRegistry.subindex, subindex: r.keyRegistry.index },
        };
        expect(hex(canonicalBindingMessage(swapped))).not.toBe(hex(canonicalBindingMessage(r)));
      }),
      fuzz(200),
    );
  });

  it('refuse, with an Error, a request that cannot be signed: a malformed key, genesis, namespace or index', () => {
    fc.assert(
      fc.property(
        request,
        fc.oneof(
          fc.record({
            publicKey: fc
              .uint8Array({ minLength: 0, maxLength: 80 })
              .filter((b) => !(b.length === 65 && b[0] === 4)),
          }),
          fc.record({ genesisHash: fc.string().filter((s) => !/^[0-9a-f]{64}$/.test(s)) }),
          fc.record({ namespace: fc.string().filter((s) => !/^eip155(:(0|[1-9][0-9]{0,19}))?$/.test(s)) }),
          fc.record({
            keyRegistry: fc.record({ index: fc.constant((1n << 64n).toString()), subindex: uint64 }),
          }),
          fc.record({
            keyRegistry: fc.record({
              index: fc.string().filter((s) => !/^(0|[1-9][0-9]{0,19})$/.test(s)),
              subindex: uint64,
            }),
          }),
        ),
        (r, bad) => {
          expect(() => canonicalBindingMessage({ ...r, ...bad })).toThrow(Error);
        },
      ),
      fuzz(400),
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------------

const anything = fc.oneof(fc.anything(), fc.jsonValue(), fc.string());
/** An object shaped like a request file with every field replaced by something that may or may not fit. */
const shapedRequest = fc.record(
  {
    v: fc.oneof(anything, fc.constantFrom(1, 2)),
    concordiumAccount: fc.oneof(anything, account),
    genesisHash: fc.oneof(anything, genesis),
    keyRegistry: fc.oneof(anything, registry),
    namespace: fc.oneof(anything, namespace),
    scheme: fc.oneof(anything, fc.constant('ethereum-personal-sign')),
    label: fc.oneof(anything, fc.string({ minLength: 1, maxLength: 20 })),
    createdAt: fc.oneof(anything, fc.constant('2026-12-03T10:00:00Z')),
  },
  { requiredKeys: [] },
);
const shapedProof = fc.record(
  {
    v: fc.oneof(anything, fc.constantFrom(1, 2)),
    request: fc.oneof(anything, shapedRequest),
    publicKey: fc.oneof(
      anything,
      bytes(65).map((b) => `04${hex(b).slice(2)}`),
    ),
    address: anything,
    signature: fc.oneof(
      anything,
      bytes(65).map((b) => `0x${hex(b)}`),
    ),
    canonicalHex: anything,
    sha256: fc.oneof(anything, genesis),
  },
  { requiredKeys: [] },
);

/** Runs a parser and says whether it returned, threw its own format error, or threw something else. */
function outcome(run: () => unknown): 'returned' | 'format-error' | Error {
  try {
    run();
    return 'returned';
  } catch (error) {
    return error instanceof BindingFormatError ? 'format-error' : (error as Error);
  }
}

describe('binding files: malformed input never throws anything but BindingFormatError', () => {
  it('request files', () => {
    fc.assert(
      fc.property(fc.oneof(anything, shapedRequest), (value) => {
        expect(['returned', 'format-error']).toContain(outcome(() => parseBindingRequestFile(value)));
      }),
      fuzz(800),
    );
  });

  it('proof files', () => {
    fc.assert(
      fc.property(fc.oneof(anything, shapedProof), (value) => {
        expect(['returned', 'format-error']).toContain(outcome(() => parseBindingProofFile(value)));
      }),
      fuzz(800),
    );
  });

  it('building a request file and turning it into the structured request', () => {
    fc.assert(
      fc.property(
        account,
        registry,
        genesis,
        fc.string({ maxLength: 100 }),
        fc.string({ maxLength: 40 }),
        anything,
        (acct, reg, gen, label, ns, key) => {
          const built = outcome(() =>
            buildBindingRequestFile({
              concordiumAccount: acct,
              genesisHash: gen,
              keyRegistry: reg,
              label,
              createdAt: '2026-12-03T10:00:00Z',
              namespace: ns,
            }),
          );
          expect(['returned', 'format-error']).toContain(built);
          const file = parseBindingRequestFile({
            v: 2,
            concordiumAccount: acct,
            genesisHash: gen,
            keyRegistry: reg,
            namespace: 'eip155:84532',
            scheme: 'ethereum-personal-sign',
            label: 'fuzz',
            createdAt: '2026-12-03T10:00:00Z',
          });
          expect(['returned', 'format-error']).toContain(outcome(() => toBindingRequest(file, String(key))));
        },
      ),
      fuzz(300),
    );
  });

  it('checkBindingProof returns a list of checks and does not throw on any input', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(anything, shapedProof), async (value) => {
        const checks = await checkBindingProof(value, {
          genesisHash: 'ab'.repeat(32),
          keyRegistry: { index: '12801', subindex: '0' },
        });
        expect(Array.isArray(checks)).toBe(true);
        // a file that does not parse must not come out as a pass
        if (outcome(() => parseBindingProofFile(value)) !== 'returned')
          expect(checks.some((c) => c.result === 'fail')).toBe(true);
      }),
      fuzz(300),
    );
  });
});
