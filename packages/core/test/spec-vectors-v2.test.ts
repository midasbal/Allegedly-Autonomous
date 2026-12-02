import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '../src/bytes.js';
import { canonicalBytes, canonicalHash, canonicalJson } from '../src/canonical-json.js';
import { decideV2 } from '../src/decide-v2.js';
import { RECORDER_MESSAGE_PREFIX_V2, verifyRecorderSignature } from '../src/receipt.js';
import { validateReceipt, validateReceiptV2 } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import type { ReceiptV2 } from '../src/types-v2.js';
import { loadNamespaceCase } from './support/fixtures.js';
import { RecordedChainReader } from './support/recorded-reader.js';
import { SPEC_DIR, schemaErrorsV1, schemaErrorsV2 } from './support/schema.js';

interface VectorV2 {
  name: string;
  provenance: 'recorded' | 'derived';
  note: string;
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

describe('receipt v2 spec vectors', () => {
  it('has the cases the draft calls for', () => {
    expect(doc.vectors.map((v) => v.name)).toEqual([
      'refuse-binding-conflict-from-recorded-reads',
      'accept-matched-caip2-recorded',
      'accept-matched-caip2-both-namespaces-read',
      'accept-migration-key-in-both-agent-in-one',
      'accept-with-unknown-read-id-replays-as-skip',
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

    it('the verdict is the one the decision function gives for the recorded matches', () => {
      const decoded = vector.body['decoded'];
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
      const decision = decideV2({ views, policy: {} });
      expect(decision.verdict.reason).toBe(vector.body['verdict'].reason);
      expect(decision.decoded.selected?.namespace ?? null).toBe(vector.body['binding'].matched);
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
          mutate(body);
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

  it('the recorded vectors replay offline with every check passing; the unknown read id is a skip', async () => {
    const fixture = loadNamespaceCase('k-binding-conflict');
    for (const name of [
      'refuse-binding-conflict-from-recorded-reads',
      'accept-matched-caip2-recorded',
      'accept-with-unknown-read-id-replays-as-skip',
    ]) {
      const vector = doc.vectors.find((v) => v.name === name)!;
      const signed =
        vector.body['recorder'] !== undefined ? { recorderSignature: doc.recorderVector.signature } : {};
      const report = await replay(
        { v: '2', id: vector.id, body: vector.body, ...signed } as unknown as ReceiptV2,
        { reader: new RecordedChainReader(fixture.calls), recorderAccountability: false },
      );
      expect(
        report.checks.filter((c) => c.result === 'fail'),
        name,
      ).toEqual([]);
      expect(report.ok, name).toBe(true);
      if (name.startsWith('accept-with-unknown')) {
        expect(report.checks.find((c) => c.name === 'read.getMetadata')?.result).toBe('skip');
      }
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
