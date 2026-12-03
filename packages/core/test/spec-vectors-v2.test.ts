import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '../src/bytes.js';
import { canonicalBytes, canonicalHash, canonicalJson } from '../src/canonical-json.js';
import { decideNative, decideV2 } from '../src/decide-v2.js';
import { applyAttestation } from '../src/attestation.js';
import { applyMandate } from '../src/mandate.js';
import { RECORDER_MESSAGE_PREFIX_V2, verifyRecorderSignature } from '../src/receipt.js';
import { validateReceipt, validateReceiptV2 } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import type { ReceiptV2, VerdictV2 } from '../src/types-v2.js';
import { FIXTURES_DIR, loadNamespaceCase } from './support/fixtures.js';
import { RecordedChainReader, type RecordedCall } from './support/recorded-reader.js';
import { SPEC_DIR, schemaErrorsV1, schemaErrorsV2 } from './support/schema.js';

interface VectorV2 {
  name: string;
  provenance: 'recorded' | 'derived';
  block: { hash: string; height: string };
  fixture: string;
  note: string;
  recorderSignature?: `0x${string}`;
  body: Record<string, any>;
  canonicalJson: string;
  canonicalUtf8Hex: string;
  id: string;
}
interface Doc {
  vectors: VectorV2[];
  dispatch: {
    cases: { name: string; body: Record<string, any>; id: string; validAs: Record<'1' | '2', boolean> }[];
  };
  recorderMessagePrefix: string;
  recorderVector: { vector: string; message: string; address: string; signature: `0x${string}` };
}
const doc = JSON.parse(readFileSync(resolve(SPEC_DIR, 'vectors/receipt-v2.vectors.json'), 'utf8')) as Doc;
const envelope = (v: '1' | '2', id: string, body: unknown) => ({ v, id, body });
/** The recorded chain responses behind a vector: a namespace fixture, or one of the live Stage 2 receipt fixtures. */
const callsOf = (fixture: string) =>
  fixture.startsWith('live-stage2/') || fixture.startsWith('live-stage3/')
    ? (
        JSON.parse(readFileSync(resolve(FIXTURES_DIR, `${fixture}.json`), 'utf8')) as {
          calls: RecordedCall[];
        }
      ).calls
    : loadNamespaceCase(fixture).calls;

describe('receipt v2 spec vectors', () => {
  it('has the cases the draft calls for', () => {
    expect(doc.vectors.map((v) => v.name)).toEqual([
      'refuse-binding-conflict-from-recorded-reads',
      'accept-matched-caip2-recorded',
      'accept-matched-caip2-both-namespaces-read',
      'accept-migration-key-in-both-agent-in-one',
      'accept-with-unknown-read-id-replays-as-skip',
      'refuse-module-untrusted',
      'accept-module-untrusted-flagged-by-record-policy',
      'accept-after-failover-from-closed-port',
      'accept-with-crosscheck-agreed',
      // recorded from the live Stage 2 runs (pass 1: owner mandate, key rotation; pass 2: the card fields; pass 3: owner
      // attestations, with the presentation carried beside the body), carried unchanged
      'attestation-accept-valid-required',
      'attestation-record-failing-accepted-and-flagged',
      'attestation-refuse-invalid-freshness-max-age-60',
      'attestation-refuse-invalid-hash-one-character-changed',
      'attestation-refuse-invalid-statement-country-excluded',
      'attestation-refuse-required-no-presentation',
      'attestation-refuse-required-owner-without-attributes',
      'card-recorded-after-owner-set-it',
      'card-recorded-with-extension-and-preflight',
      'mandate-absent-accept-after-clear',
      'mandate-accept-within-limits',
      'mandate-refuse-above-max',
      'mandate-refuse-expired',
      'mandate-refuse-payee-outside-list',
      'mandate-refuse-required-absent',
      'pin-continued-after-rotation',
      'refuse-key-revoked-old-key-after-rotation',
      // recorded from the live Stage 3 runs of the native Concordium rail (those refused before any chain read pin no block and
      // are live fixtures, not vectors)
      'evm-accept-payee-required-recorder-accountable',
      'native-accept-ccd-payee-required-recorder-accountable',
      'native-accept-ccd-sponsored-settled',
      'native-accept-eudemo-agent-wallet-settled',
      'native-refuse-eudemo-from-owner-wallet-mismatch',
      'native-refuse-signature-mismatch-nonce-changed',
      'native-refuse-wallet-mismatch',
    ]);
    expect(doc.dispatch.cases.map((c) => c.name)).toEqual(['a-v1-body', 'a-v2-body']);
    expect(doc.recorderMessagePrefix).toBe(RECORDER_MESSAGE_PREFIX_V2);
  });

  describe.each(doc.vectors)('$name', (vector) => {
    it('canonical text, canonical bytes and id are reproduced', () => {
      expect(canonicalJson(vector.body)).toBe(vector.canonicalJson);
      expect(bytesToHex(canonicalBytes(vector.body))).toBe(vector.canonicalUtf8Hex);
      expect(canonicalHash(vector.body)).toBe(vector.id);
    });

    it('the validator and the JSON Schema both accept it', () => {
      const receipt = envelope('2', vector.id, vector.body);
      expect(validateReceiptV2(receipt)).toEqual([]);
      expect(validateReceipt(receipt)).toEqual([]);
      expect(schemaErrorsV2(receipt)).toEqual([]);
    });

    it('is recorded, and says at which finalized block', () => {
      expect(vector.provenance).toBe('recorded');
      expect(vector.block).toEqual({
        hash: vector.body['chain'].block.hash,
        height: vector.body['chain'].block.height,
      });
      expect(vector.block.hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('the verdict is the one the decision function gives for the recorded matches', () => {
      const decoded = vector.body['decoded'];
      const native = vector.body['payment'].payloadKind === 'ccd-exact-sponsored-v1';
      if (decoded === null) {
        // a module refusal, or a native payment whose signature did not verify, reads nothing from the registries, so there is
        // nothing to decide over
        expect(vector.body['verdict'].reason).toBe(native ? 'signature_mismatch' : 'module_untrusted');
        expect(vector.body['reads']).toEqual([]);
        return;
      }
      const views = decoded.matches.map((m: Record<string, any>) => ({
        namespace: m.namespace,
        key: m.keyOwner === null ? null : { owner: m.keyOwner, status: m.keyStatus },
        agent:
          m.tokenId === null
            ? null
            : {
                tokenId: m.tokenId,
                owner: m.agentOwner,
                status: m.agentStatus,
                agentWallet: m.agentOwner,
                hasExternalReference: true,
                revocationReason: null,
                revokedAt: null,
                agentUri: null,
                metadataHash: null,
              },
      }));
      const pin = vector.body['policy'].pin;
      const policy = pin === undefined ? {} : { pin };
      const match = decoded.matches[0];
      // a native payment is decided by its own function over what the receipt records of the agent and its wallet: no key
      // record exists, and none is made up for the occasion
      const decision = native
        ? decideNative({
            agent:
              match.tokenId === null
                ? null
                : {
                    tokenId: match.tokenId,
                    owner: match.agentOwner,
                    status: match.agentStatus,
                    agentWallet: decoded.agentWallet,
                    hasExternalReference: false,
                    revocationReason: null,
                    revokedAt: null,
                    agentUri: decoded.agentUri,
                    metadataHash: decoded.metadataHash,
                  },
            wallet: match.agentStatus === 'Active' ? decoded.agentWallet : undefined,
            sender: vector.body['payment'].transaction.sender,
            policy,
          })
        : decideV2({ views, policy });
      if (native) {
        expect(match.via).toBe('agent-wallet');
        expect(match.keyOwner).toBeNull();
        expect(match.keyStatus).toBeNull();
      }
      const mandate = decoded.mandate;
      const attestation = decoded.attestation;
      if (decision.verdict.decision !== 'accept') {
        expect(decision.verdict.reason).toBe(vector.body['verdict'].reason);
      } else if (mandate === undefined && attestation === undefined) {
        expect(decision.verdict.reason).toBe(vector.body['verdict'].reason);
      } else {
        // the decision accepted: the owner mandate recorded in the receipt is applied to it by the same function the gate used,
        // and then the owner attestation. The verdict must be what that gives for the recorded bytes, the block's slot time,
        // the recorded payment and the recorded attestation outcome.
        let verdict: VerdictV2 = decision.verdict;
        let decodedNow = decision.decoded;
        if (mandate !== undefined) {
          const auth = vector.body['payment'].authorization;
          const applied = applyMandate({
            verdict,
            decoded: decodedNow,
            policy: vector.body['policy'].mandate,
            valueHex: mandate.valueHex,
            slotUnix: Math.floor(Date.parse(vector.body['chain'].block.slotTime) / 1000),
            agentOwner: decoded.selected.keyOwner,
            payment: {
              network: vector.body['payment'].requirements.network,
              asset: vector.body['payment'].requirements.asset,
              // a native payment moves what the requirements name and the transaction carries
              payTo: native ? vector.body['payment'].requirements.payTo : auth.to,
              value: native ? vector.body['payment'].transaction.amount : auth.value,
            },
          });
          expect(applied.decoded.mandate).toEqual(mandate);
          verdict = applied.verdict;
          decodedNow = applied.decoded;
        }
        if (attestation !== undefined && verdict.decision === 'accept') {
          const applied = applyAttestation({
            verdict,
            decoded: decodedNow,
            mode: vector.body['policy'].attestation,
            attestation,
          });
          expect(applied.decoded.attestation).toEqual(attestation);
          verdict = applied.verdict;
        }
        expect(verdict).toEqual(vector.body['verdict']);
      }
      expect(decision.decoded.selected?.namespace ?? null).toBe(vector.body['binding'].matched);
      expect(decision.pin).toEqual(
        vector.body['pin'].result === 'continued' ? vector.body['pin'] : decision.pin,
      );
    });

    it('is rejected under the v1 rules, which do not read a v2 body', () => {
      expect(validateReceipt(envelope('1', vector.id, vector.body)).length).toBeGreaterThan(0);
      expect(schemaErrorsV1(envelope('1', vector.id, vector.body)).length).toBeGreaterThan(0);
    });
  });

  it('the validator and the schema agree on every vector, and on every vector with one thing broken', () => {
    const breakers: [string, (b: Record<string, any>) => void][] = [
      ['an unknown body property', (b) => void (b['extra'] = 1)],
      ['a namespace that is not CAIP-2', (b) => void (b['binding'].accepted[0] = 'eip155:01')],
      ['a matched namespace that was not accepted', (b) => void (b['binding'].matched = 'eip155:1')],
      ['a payer of another kind', (b) => void (b['payer'].kind = 'ccd-account')],
      ['a payload kind that is not supported', (b) => void (b['payment'].payloadKind = 'other')],
      ['a read of another kind', (b) => void (b['reads'][0].kind = 'rpc')],
      [
        'a verdict that is not a v2 reason shape',
        (b) => void (b['verdict'] = { decision: 'refuse', reason: 'binding_conflict' }),
      ],
      ['a missing policy.acceptNamespaces', (b) => void delete b['policy'].acceptNamespaces],
      ['a notice that claims proof of payment', (b) => void (b['notice'] = 'Proof of payment.')],
      ['a decoded match list in the wrong order', (b) => b['decoded'].matches.reverse()],
    ];
    for (const vector of doc.vectors) {
      for (const [label, mutate] of breakers) {
        const body = structuredClone(vector.body);
        try {
          // a native vector's payer already is a Concordium account: another kind for it is an EVM key
          if (
            label === 'a payer of another kind' &&
            vector.body['payment'].payloadKind === 'ccd-exact-sponsored-v1'
          )
            body['payer'].kind = 'evm-key';
          else mutate(body);
        } catch {
          continue;
        }
        const receipt = envelope('2', 'a'.repeat(64), body);
        const validatorRejects = validateReceiptV2(receipt).length > 0;
        const schemaRejects = schemaErrorsV2(receipt).length > 0;
        // These are rules across fields (the order of the matches, matched being one of accepted). JSON Schema cannot
        // express them, so only the validator is asked about them.
        if (label === 'a decoded match list in the wrong order') {
          expect(validatorRejects, `${vector.name}: ${label}`).toBe(
            vector.body['decoded'].matches.length > 1,
          );
          continue;
        }
        if (label === 'a matched namespace that was not accepted') {
          expect(validatorRejects, `${vector.name}: ${label}`).toBe(true);
          continue;
        }
        expect(validatorRejects, `${vector.name}: ${label} (validator)`).toBe(true);
        expect(schemaRejects, `${vector.name}: ${label} (schema)`).toBe(true);
      }
    }
  });

  it('the recorder signature uses the v2 prefix and verifies against the address in the body', async () => {
    const vector = doc.vectors.find((v) => v.name === doc.recorderVector.vector)!;
    expect(doc.recorderVector.message).toBe(`${RECORDER_MESSAGE_PREFIX_V2}${vector.id}`);
    expect(vector.body['recorder'].address).toBe(doc.recorderVector.address);
    const receipt = {
      v: '2',
      id: vector.id,
      body: vector.body,
      recorderSignature: doc.recorderVector.signature,
    } as unknown as ReceiptV2;
    expect(await verifyRecorderSignature(receipt)).toMatchObject({ present: true, ok: true });
    expect(validateReceiptV2(receipt)).toEqual([]);
    expect(schemaErrorsV2(receipt)).toEqual([]);
  });

  it('every vector replays offline against its own recorded reads with every check passing', async () => {
    for (const vector of doc.vectors) {
      const calls = callsOf(vector.fixture);
      // the throwaway-recorder vector is signed by the recorder vector's signature, and a live vector by its own
      const signed =
        vector.name === doc.recorderVector.vector
          ? { recorderSignature: doc.recorderVector.signature }
          : vector.recorderSignature !== undefined
            ? { recorderSignature: vector.recorderSignature }
            : {};
      const report = await replay(
        { v: '2', id: vector.id, body: vector.body, ...signed } as unknown as ReceiptV2,
        { reader: new RecordedChainReader(calls), recorderAccountability: false },
      );
      expect(
        report.checks.filter((c) => c.result === 'fail'),
        vector.name,
      ).toEqual([]);
      expect(report.ok, vector.name).toBe(true);
    }
  });

  it('a read id this verifier does not replay is a skip, and the receipt still passes', async () => {
    const vector = doc.vectors.find((v) => v.name === 'accept-with-unknown-read-id-replays-as-skip')!;
    const report = await replay({ v: '2', id: vector.id, body: vector.body } as unknown as ReceiptV2, {
      reader: new RecordedChainReader(loadNamespaceCase(vector.fixture).calls),
      recorderAccountability: false,
    });
    expect(report.checks.find((c) => c.name === 'read.operatorOf')?.result).toBe('skip');
    expect(report.ok).toBe(true);
  });

  it('the module vectors: the refusal replays with the module confirmed, the flagged accept warns a stricter verifier', async () => {
    const refusal = doc.vectors.find((v) => v.name === 'refuse-module-untrusted')!;
    const flagged = doc.vectors.find((v) => v.name === 'accept-module-untrusted-flagged-by-record-policy')!;
    const calls = new RecordedChainReader(loadNamespaceCase(refusal.fixture).calls);
    const one = await replay({ v: '2', id: refusal.id, body: refusal.body } as unknown as ReceiptV2, {
      reader: calls,
      recorderAccountability: false,
    });
    expect(one.checks.find((c) => c.name === 'module.ref')?.result).toBe('pass');
    expect(refusal.body['verdict'].detail).toMatchObject({ registry: 'agentRegistry' });
    expect(flagged.body['chain'].untrustedModules).toEqual([refusal.body['verdict'].detail]);
    expect(flagged.body['policy'].modules).toBe('record');
    const strict = await replay({ v: '2', id: flagged.id, body: flagged.body } as unknown as ReceiptV2, {
      reader: calls,
      recorderAccountability: false,
      trustedModules: { keyRegistry: [], agentRegistry: [] },
    });
    expect(strict.ok).toBe(true);
    expect(strict.checks.find((c) => c.name === 'modules.trusted')?.result).toBe('warn');
  });

  it('the vectors with nodes carry them in the hashed body, and the replay lists them without using them', async () => {
    for (const [name, role] of [
      ['accept-after-failover-from-closed-port', 'failover'],
      ['accept-with-crosscheck-agreed', 'crosscheck'],
    ] as const) {
      const vector = doc.vectors.find((v) => v.name === name)!;
      expect(vector.body['chain'].nodes.map((n: { role: string }) => n.role)).toContain(role);
      const edited = structuredClone(vector.body);
      edited['chain'].nodes = [{ endpoint: 'z.test:1', transport: 'tls', role: 'primary' }];
      expect(canonicalHash(edited)).not.toBe(vector.id);
      const report = await replay(
        { v: '2', id: canonicalHash(edited), body: edited } as unknown as ReceiptV2,
        {
          reader: new RecordedChainReader(loadNamespaceCase(vector.fixture).calls),
          recorderAccountability: false,
        },
      );
      expect(report.ok, name).toBe(true);
    }
  });
});

describe('dispatch: one body under the rules of both versions', () => {
  it.each(doc.dispatch.cases)('$name is valid only under the version it was made for', (c) => {
    for (const version of ['1', '2'] as const) {
      const receipt = envelope(version, c.id, c.body);
      const validator = validateReceipt(receipt).length === 0;
      const schema = (version === '1' ? schemaErrorsV1(receipt) : schemaErrorsV2(receipt)).length === 0;
      expect(validator, `validator under v${version}`).toBe(c.validAs[version]);
      expect(schema, `schema under v${version}`).toBe(c.validAs[version]);
    }
  });

  it('the id is the same function of the body under both versions, and the prefix of the recorder message is not', () => {
    for (const c of doc.dispatch.cases) expect(canonicalHash(c.body)).toBe(c.id);
    expect(RECORDER_MESSAGE_PREFIX_V2).toBe('allegedly-autonomous/receipt/v2:');
  });
});
