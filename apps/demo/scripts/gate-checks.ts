// Calls the real gate's verify hook (the one a seller runs before it asks the facilitator anything) against the live
// Concordium testnet, with a signed x402 authorization that is never submitted anywhere. No facilitator exists in this
// process, so no funds can move whatever the verdict is. The gate is built from the environment exactly as the seller
// builds it: the endpoints, the cross-check and the deadline (AA_CONCORDIUM_ENDPOINTS, AA_ALLOW_PLAINTEXT, AA_CROSSCHECK,
// AA_NODE_DEADLINE_MS), the module policy and trusted set (AA_MODULES, AA_TRUSTED_MODULES_FILE) and the recorder key.
//
//   tsx scripts/gate-checks.ts <label>
// Environment: AA_KEY_FILE (the key that signs the authorization), AA_SELLER_PAY_TO, AA_RECORDER_KEY_FILE,
// AA_EVIDENCE_DIR (a directory outside the repository, where the receipt is written as <label>.json).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { DEFAULT_POLICY, readerFromEnv, type Hex, type ReceiptV2 } from '@allegedly-autonomous/core';
import { AccountabilityGate, FileReceiptStore, loadRecorder } from '@allegedly-autonomous/gate';
import { readKeyFile } from '../src/key-file.js';
import { moduleSettings } from '../src/module-settings.js';

const label = process.argv[2];
if (label === undefined || !/^[a-z0-9-]{1,60}$/.test(label)) throw new Error('usage: gate-checks.ts <label>');
const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
// Optional, for the owner mandate checks: a different amount (AA_AMOUNT), a payee other than the seller's
// (AA_PAYTO_OVERRIDE), and the mandate policy the gate runs under (AA_MANDATE, default off). The authorization is signed
// against these requirements and handed to the gate's verify hook, and it goes nowhere else.
const amount = process.env['AA_AMOUNT'] ?? '1000';
if (!/^[1-9][0-9]{0,18}$/.test(amount)) throw new Error('AA_AMOUNT must be a positive integer');
const payTo = process.env['AA_PAYTO_OVERRIDE'] ?? env('AA_SELLER_PAY_TO');
if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw new Error('the payee must be an EVM address');
const mandate = process.env['AA_MANDATE'] ?? 'off';
if (mandate !== 'off' && mandate !== 'enforce' && mandate !== 'require')
  throw new Error('AA_MANDATE must be off, enforce or require');
const requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: USDC,
  amount,
  payTo,
  maxTimeoutSeconds: 600,
  extra: { name: 'USDC', version: '2' },
};
const account = privateKeyToAccount(await readKeyFile(env('AA_KEY_FILE'), 'key'));
const nonce = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}` as Hex;
const authorization = {
  from: account.address,
  to: requirements.payTo,
  value: requirements.amount,
  validAfter: '0',
  validBefore: String(Math.floor(Date.now() / 1000) + 90),
  nonce,
};
const signature = await account.signTypedData({
  domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: USDC },
  types: {
    TransferWithAuthorization: [
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' },
      { name: 'validBefore', type: 'uint256' },
      { name: 'nonce', type: 'bytes32' },
    ],
  },
  primaryType: 'TransferWithAuthorization',
  message: {
    from: authorization.from,
    to: authorization.to as Hex,
    value: BigInt(authorization.value),
    validAfter: 0n,
    validBefore: BigInt(authorization.validBefore),
    nonce,
  },
});
const paymentPayload = { x402Version: 2, accepted: requirements, payload: { authorization, signature } };

const reader = readerFromEnv(process.env);
const settings = await moduleSettings(process.env);
const recorder = await loadRecorder(process.env);
const storeDir = mkdtempSync(join(tmpdir(), 'allegedly-gate-checks-'));
const store = await FileReceiptStore.open({ dir: storeDir });
const events: unknown[] = [];
const gate = new AccountabilityGate({
  reader,
  recorder,
  store,
  policy: { ...DEFAULT_POLICY, modules: settings.modules, mandate },
  ...(settings.trustedModules ? { trustedModules: settings.trustedModules } : {}),
  log: (event) => void events.push(event),
});

const started = performance.now();
const outcome = await gate.beforeVerify({ paymentPayload, requirements } as never);
const ms = Math.round(performance.now() - started);
const receipt = (await store.list({ limit: 1 }))[0]?.receipt as ReceiptV2 | undefined;
await store.close();

const dir = env('AA_EVIDENCE_DIR');
mkdirSync(dir, { recursive: true });
if (receipt !== undefined) writeFileSync(join(dir, `${label}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(
  JSON.stringify(
    {
      label,
      payer: account.address,
      ms,
      outcome:
        outcome === undefined
          ? 'accepted (the gate lets the request go on to the facilitator, which does not exist here)'
          : outcome,
      verdict: receipt?.body.verdict,
      mandatePolicy: receipt?.body.policy.mandate,
      mandate: receipt?.body.decoded?.mandate?.status,
      matched: receipt?.body.binding.matched,
      modulesPolicy: receipt?.body.policy.modules,
      untrustedModules: receipt?.body.chain?.untrustedModules,
      nodes: receipt?.body.chain?.nodes,
      block: receipt?.body.chain?.block,
      readCount: receipt?.body.reads.length,
      receiptId: receipt?.id,
      signedByRecorder: receipt?.recorderSignature !== undefined,
    },
    null,
    2,
  ),
);
process.exit(0);
