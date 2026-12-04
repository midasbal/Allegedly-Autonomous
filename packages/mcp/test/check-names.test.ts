// Every check name this software makes today is accepted by the check-name rule of the MCP server (provenance.ts), so none of them is
// wrapped as outside text. The names are those of real replays (the recorded live receipts and the namespace cases, with and without
// the recorder's own reads) and of every bundle vector. A name the rule does not accept would still be SAFE (it would be wrapped), and
// this test is there so that a new check name is noticed and listed instead of silently becoming unreadable.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  finalizeReceiptV2,
  parseRequirements,
  receiptId,
  replay,
  resolveV2,
  verifyBundleOffline,
} from '@allegedly-autonomous/core';
import { RecordedChainReader } from '../../core/test/support/recorded-reader.js';
import { FIXTURES } from './support/scenarios.js';
import { CHECK_NAME } from '../src/provenance.js';

const names = new Set<string>();
const note = (checks: { name: string }[]): void => checks.forEach((c) => names.add(c.name));

describe('the check names of real reports are accepted by the check-name rule', () => {
  it('replays of the live recorded receipts, with the recorder check on and off', async () => {
    const dir = resolve(FIXTURES, 'live-native-rail');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const fixture = JSON.parse(readFileSync(resolve(dir, file), 'utf8')) as {
        receipt?: { body: never; recorderSignature?: `0x${string}` };
        calls?: ConstructorParameters<typeof RecordedChainReader>[0];
      };
      if (fixture.receipt === undefined || fixture.calls === undefined) continue;
      const receipt = {
        v: '2',
        id: receiptId(fixture.receipt.body),
        body: fixture.receipt.body,
        ...(fixture.receipt.recorderSignature
          ? { recorderSignature: fixture.receipt.recorderSignature }
          : {}),
      };
      for (const recorderAccountability of [true, false])
        note(
          (
            await replay(receipt as never, {
              reader: new RecordedChainReader(fixture.calls),
              recorderAccountability,
            })
          ).checks,
        );
    }
  });

  it('replays of receipts resolved from every recorded namespace case', async () => {
    const dir = resolve(FIXTURES, 'recorded-ns');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const c = JSON.parse(readFileSync(resolve(dir, file), 'utf8')) as {
        paymentPayload: unknown;
        requirements: unknown;
        policy: never;
        nowUnix: number;
        calls: ConstructorParameters<typeof RecordedChainReader>[0];
      };
      const reader = new RecordedChainReader(c.calls);
      const r = await resolveV2({
        paymentPayload: c.paymentPayload,
        requirements: parseRequirements(c.requirements),
        policy: c.policy,
        reader,
        nowUnix: c.nowUnix,
      });
      const receipt = await finalizeReceiptV2(r.body, {});
      note((await replay(receipt, { reader: new RecordedChainReader(c.calls) })).checks);
    }
  });

  it('offline verification of every bundle vector', async () => {
    const doc = JSON.parse(
      readFileSync(resolve(FIXTURES, '../../../../spec/vectors/bundle-v1.vectors.json'), 'utf8'),
    ) as { vectors: { bundle: unknown }[] };
    for (const v of doc.vectors) note((await verifyBundleOffline(v.bundle)).checks);
  });

  it('every name collected is accepted, and the collection is not empty', () => {
    expect(names.size).toBeGreaterThan(40);
    const refused = [...names].filter((name) => !CHECK_NAME(name));
    expect(refused).toEqual([]);
  });
});
