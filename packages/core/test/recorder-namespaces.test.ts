import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ACCOUNTABILITY_EXTENSION_KEY } from '../src/extension-key.js';
import { bytesToHex, compressPublicKey, hexToBytes } from '../src/index.js';
import { finalizeReceiptV2, recorderFromAccount } from '../src/receipt.js';
import { validateReceipt } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import { resolveV2 } from '../src/resolver-v2.js';
import type { Policy, X402Requirements } from '../src/types.js';
import type { ReceiptV2 } from '../src/types-v2.js';
import { buildSponsoredTx, throwawayAccount } from './support/ccd-tx.js';
import { WORLD_BLOCK, newWorld, nativeReader, type NativeWorld } from './support/native-world.js';
import { schemaErrorsV2 } from './support/schema.js';

// A native payment is signed by a Concordium account, so the namespace of its binding is `ccd-account`; the RECORDER of its receipt
// is a secp256k1 key, which is bound (if it is) under an EVM namespace. A replay that looked for the recorder in the payment's
// own namespaces found `key_not_bound` for every native receipt, however accountable the recorder was (observed live, Stage 3
// pass 2, A1). The receipt now says where its recorder is bound (`body.recorder.namespaces`) and the replay looks there.
const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const TOKEN = '6b06000000000000';
const NOW = Math.floor(Date.parse(WORLD_BLOCK.slotTime) / 1000);
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};
const EVM = 'eip155:84532';

const sender = throwawayAccount();
const sponsor = throwawayAccount();
const seller = throwawayAccount();
const owner = throwawayAccount();
const recorderAccount = privateKeyToAccount(generatePrivateKey());
const recorderKey = bytesToHex(compressPublicKey(hexToBytes(recorderAccount.publicKey)));
const RECORDER_AGENT = '7a07000000000000';

const requirements: X402Requirements = {
  scheme: 'exact',
  network: NETWORK,
  asset: 'CCD',
  amount: '1000',
  payTo: seller.address,
  maxTimeoutSeconds: 60,
  extra: { feePayer: sponsor.address },
};
const policy: Policy = { id: 'native-test', version: '1', allowedNetworks: [NETWORK] };

/** A world where the payer's agent exists and the recorder's key is (or is not) bound under `namespace` to an Active agent. */
const worldWith = (recorderBound: string | null): NativeWorld =>
  newWorld({
    agents: {
      [TOKEN]: { owner: owner.address, wallet: sender.address },
      ...(recorderBound === null
        ? {}
        : {
            [RECORDER_AGENT]: {
              owner: owner.address,
              wallet: null,
              externalKey: { namespace: recorderBound, publicKey: recorderKey },
            },
          }),
    },
    keys: { [sender.address]: sender.keys },
    evmKeys: recorderBound === null ? {} : { [`${recorderBound}|${recorderKey}`]: { owner: owner.address } },
  });

async function receiptOf(world: NativeWorld, namespaces: string[] | undefined): Promise<ReceiptV2> {
  const built = await buildSponsoredTx({
    sender,
    sponsor: sponsor.address,
    payTo: seller.address,
    amount: 1000n,
    expiry: NOW + 55,
  });
  const resolution = await resolveV2({
    paymentPayload: {
      x402Version: 2,
      accepted: requirements,
      payload: { signedTransaction: JSON.parse(JSON.stringify(built.signedTransaction)) },
      extensions: { [ACCOUNTABILITY_EXTENSION_KEY]: { agentToken: TOKEN } },
    },
    requirements,
    policy,
    reader: nativeReader(world),
    trustedModules: MODULES,
    nowUnix: NOW,
    recorder: { address: recorderAccount.address, ...(namespaces ? { namespaces } : {}) },
  });
  expect(resolution.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
  return finalizeReceiptV2(resolution.body, { recorder: recorderFromAccount(recorderAccount) });
}
const replayWith = (receipt: ReceiptV2, world: NativeWorld) =>
  replay(receipt, { reader: nativeReader(world), trustedModules: MODULES, recorderAccountability: true });
const recorderCheck = (report: { checks: { name: string; result: string; detail: string }[] }) =>
  report.checks.find((c) => c.name === 'recorder.accountable')!;

describe('the recorder of a native receipt is resolved where the receipt says it is bound', () => {
  it('passes for a native receipt whose recorder is an Active agent under the namespace the receipt names', async () => {
    const world = worldWith(EVM);
    const receipt = await receiptOf(world, [EVM]);
    expect(receipt.body.binding.accepted).toEqual(['ccd-account']);
    expect(receipt.body.recorder?.namespaces).toEqual([EVM]);
    const report = await replayWith(receipt, world);
    expect(recorderCheck(report).result).toBe('pass');
    expect(recorderCheck(report).detail).toContain(RECORDER_AGENT);
    expect(report.ok).toBe(true);
  });

  it('still warns, as key_not_bound, when the recorder key is not bound where the receipt says: the check is real', async () => {
    const world = worldWith(null);
    const report = await replayWith(await receiptOf(world, [EVM]), world);
    expect(recorderCheck(report).result).toBe('warn');
    expect(recorderCheck(report).detail).toContain('key_not_bound');
  });

  it('does not look in a namespace the receipt does not name', async () => {
    const world = worldWith('eip155:1');
    const report = await replayWith(await receiptOf(world, [EVM]), world);
    expect(recorderCheck(report).result).toBe('warn');
  });

  it('a native receipt made before the declaration says why it could not resolve the recorder, not key_not_bound', async () => {
    const world = worldWith(EVM);
    const report = await replayWith(await receiptOf(world, undefined), world);
    const check = recorderCheck(report);
    expect(check.result).toBe('warn');
    expect(check.detail).toContain('does not say in which namespace its recorder key is bound');
    expect(check.detail).not.toContain('key_not_bound');
  });

  it('the receipt with the declaration is valid by the validator and the schema', async () => {
    const receipt = await receiptOf(worldWith(EVM), [EVM, 'eip155']);
    expect(validateReceipt(receipt)).toEqual([]);
    expect(schemaErrorsV2(receipt)).toEqual([]);
  });

  it.each([
    ['ccd-account', ['ccd-account']],
    ['an empty list', []],
    ['a repeated namespace', [EVM, EVM]],
    ['a namespace that is not one', ['solana:1']],
  ])('the validator and the schema both refuse recorder.namespaces: %s', async (_name, namespaces) => {
    const receipt = await receiptOf(worldWith(EVM), [EVM]);
    const forged = structuredClone(receipt) as ReceiptV2;
    (forged.body.recorder as { namespaces: string[] }).namespaces = namespaces as string[];
    expect(validateReceipt(forged).length).toBeGreaterThan(0);
    expect(schemaErrorsV2(forged).length).toBeGreaterThan(0);
  });
});
