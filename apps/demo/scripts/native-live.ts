// Live checks of the native rail against a running seller and facilitator. It signs real transactions with the keys it is told
// to, and NEVER submits one itself: a payment it sends is judged by the seller's gate, and only an accepted one is handed to the
// facilitator, which is the only thing that can sponsor and submit. Nothing here prints a key.
//
//   tsx scripts/native-live.ts dry <asset>
//       DRY RUN: signs the payment of the agent wallet and asks the facilitator to VERIFY it (it checks the sender signature,
//       the sponsor, the recipient, the amount, the nonce and the balance, and submits nothing). Prints the answer.
//   tsx scripts/native-live.ts refuse <case>
//       Sends one payment that the gate must refuse, to the seller, and prints the status, the refusal and the receipt id.
//       Cases: no-token | not-the-wallet | tampered-amount | tampered-nonce | sponsor-not-fee-payer
//
// Environment: AA_LIVE_URL (the paid URL, default http://127.0.0.1:4021/api/ping), AA_LIVE_FACILITATOR (default
// http://127.0.0.1:4022), AA_LIVE_WALLET_KEY / AA_LIVE_WALLET_ADDRESS (the agent wallet), AA_LIVE_OTHER_KEY /
// AA_LIVE_OTHER_ADDRESS (an account that is not the agent's wallet), AA_LIVE_TOKEN (the agent token).
import { readFileSync } from 'node:fs';
import { AccountAddress, buildBasicAccountSigner } from '@concordium/web-sdk';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { ACCOUNTABILITY_EXTENSION_KEY } from '@allegedly-autonomous/core';
import { CCD_NETWORK } from '../src/config.js';

const env = (name: string, fallback?: string): string => {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') throw new Error(`set ${name}`);
  return value;
};
const URL_PAID = env('AA_LIVE_URL', 'http://127.0.0.1:4021/api/ping');
const FACILITATOR = env('AA_LIVE_FACILITATOR', 'http://127.0.0.1:4022');
const TOKEN = env('AA_LIVE_TOKEN', '6b06000000000000');
const key = (file: string): string => readFileSync(file, 'utf8').trim();
const schemeFor = (keyFile: string, address: string) =>
  new ExactConcordiumScheme({
    accountAddress: AccountAddress.fromBase58(address),
    signer: buildBasicAccountSigner(key(keyFile)),
  });

interface Entry {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  extra?: Record<string, unknown>;
}
const [command, arg] = process.argv.slice(2);

const challenge = async () => {
  const response = await fetch(URL_PAID);
  if (response.status !== 402) throw new Error(`expected a 402 challenge, got ${response.status}`);
  const header = response.headers.get('payment-required');
  if (header === null) throw new Error('the challenge carries no payment-required header');
  return JSON.parse(Buffer.from(header, 'base64').toString('utf8')) as {
    accepts: Entry[];
    resource: unknown;
    extensions?: Record<string, unknown>;
  };
};

async function build(
  asset: string,
  who: { keyFile: string; address: string },
  options: { token: string | null; tamper?: (tx: Record<string, any>) => void; sponsor?: boolean },
) {
  const required = await challenge();
  const entry = required.accepts.find((a) => a.network === CCD_NETWORK && a.asset === asset);
  if (entry === undefined) throw new Error(`the seller lists no ${asset} entry on ${CCD_NETWORK}`);
  const created = await schemeFor(who.keyFile, who.address).createPaymentPayload(2, entry as never);
  const payload = JSON.parse(JSON.stringify(created.payload)) as { signedTransaction: Record<string, any> };
  options.tamper?.(payload.signedTransaction);
  const declared = required.extensions?.[ACCOUNTABILITY_EXTENSION_KEY] as object | undefined;
  const body = {
    x402Version: 2,
    resource: required.resource,
    accepted: entry,
    payload,
    extensions: {
      ...required.extensions,
      ...(options.token === null
        ? {}
        : { [ACCOUNTABILITY_EXTENSION_KEY]: { ...(declared ?? {}), agentToken: options.token } }),
    },
  };
  return { entry, body, header: Buffer.from(JSON.stringify(body)).toString('base64') };
}

const wallet = () => ({ keyFile: env('AA_LIVE_WALLET_KEY'), address: env('AA_LIVE_WALLET_ADDRESS') });
const other = () => ({ keyFile: env('AA_LIVE_OTHER_KEY'), address: env('AA_LIVE_OTHER_ADDRESS') });

if (command === 'dry') {
  const built = await build(arg ?? 'CCD', wallet(), { token: TOKEN });
  const answer = await fetch(`${FACILITATOR}/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paymentPayload: built.body, paymentRequirements: built.entry }),
  });
  console.log(
    `DRY RUN (facilitator verify only; nothing submitted): ${answer.status} ${await answer.text()}`,
  );
} else if (command === 'refuse') {
  const kind = arg ?? '';
  const asset = process.env['AA_LIVE_ASSET'] ?? 'CCD';
  const built =
    kind === 'no-token'
      ? await build(asset, wallet(), { token: null })
      : kind === 'not-the-wallet'
        ? await build(asset, other(), { token: TOKEN })
        : kind === 'tampered-amount'
          ? // one character of the amount changed after the sender signed
            await build(asset, wallet(), {
              token: TOKEN,
              tamper: (tx) => void (tx['payload'].amount = String(Number(tx['payload'].amount) + 1)),
            })
          : kind === 'tampered-nonce'
            ? // a field no check but the signature looks at: the nonce, changed after signing
              await build(asset, wallet(), {
                token: TOKEN,
                tamper: (tx) => void (tx['header'].nonce = Number(tx['header'].nonce) + 1),
              })
            : undefined;
  if (built === undefined) throw new Error('unknown case');
  const response = await fetch(URL_PAID, { headers: { 'PAYMENT-SIGNATURE': built.header } });
  console.log(
    JSON.stringify({
      case: kind,
      status: response.status,
      receiptId: response.headers.get('x-allegedly-receipt'),
      body: await response.text(),
    }),
  );
} else {
  console.error('usage: dry <asset> | refuse <no-token|not-the-wallet|tampered-amount|tampered-nonce>');
  process.exitCode = 2;
}
process.exit(process.exitCode ?? 0);
