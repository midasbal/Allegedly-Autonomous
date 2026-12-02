// Runs the gate's resolution (resolveV2 with the gate's default policy: eip155:84532, then eip155) for the key in
// AA_KEY_FILE, against the live Concordium testnet, and prints the verdict, the matched namespace and what each
// namespace held. The authorization it signs is inert: it expires in AA_VALID_SECONDS (default 90), goes to no
// facilitator and settles nothing. The receipt is written to AA_EVIDENCE_DIR/<label>.json (unsigned).
//
//   tsx scripts/gate-resolution.ts <label>
// Environment: AA_KEY_FILE (a key file), AA_SELLER_PAY_TO, AA_EVIDENCE_DIR (a directory outside the repository).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import {
  GrpcWebChainReader,
  finalizeReceiptV2,
  replay,
  resolveV2,
  type Hex,
} from '@allegedly-autonomous/core';
import { readKeyFile } from '../src/key-file.js';

const label = process.argv[2];
if (label === undefined || !/^[a-z0-9-]{1,60}$/.test(label))
  throw new Error('usage: gate-resolution.ts <label>');
const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: USDC,
  amount: '1000',
  payTo: env('AA_SELLER_PAY_TO'),
  maxTimeoutSeconds: 600,
  extra: { name: 'USDC', version: '2' },
};
const account = privateKeyToAccount(await readKeyFile(env('AA_KEY_FILE'), 'key'));
const nowUnix = Math.floor(Date.now() / 1000);
const nonce = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}` as Hex;
const authorization = {
  from: account.address,
  to: requirements.payTo,
  value: requirements.amount,
  validAfter: '0',
  validBefore: String(nowUnix + Number(process.env['AA_VALID_SECONDS'] ?? '90')),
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

const reader = new GrpcWebChainReader();
const { body, verdict } = await resolveV2({ paymentPayload, requirements, reader, nowUnix });
const receipt = await finalizeReceiptV2(body, {});
const report = await replay(receipt, { reader, recorderAccountability: false });

const dir = env('AA_EVIDENCE_DIR');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `${label}.json`), `${JSON.stringify(receipt, null, 2)}\n`);

console.log(
  JSON.stringify(
    {
      label,
      payer: account.address,
      verdict,
      matched: body.binding.matched,
      accepted: body.binding.accepted,
      block: body.chain === null ? null : { height: body.chain.block.height, hash: body.chain.block.hash },
      matches: body.decoded?.matches ?? null,
      receiptId: receipt.id,
      replay: { ok: report.ok, failed: report.checks.filter((c) => c.result === 'fail').map((c) => c.name) },
    },
    null,
    2,
  ),
);
