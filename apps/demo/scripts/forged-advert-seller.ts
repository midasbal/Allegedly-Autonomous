// A test double, for the payee check's refusal before signing. It stands in front of a real seller on a loopback port and passes the
// real seller's 402 through with ONE change: the advertised payee key is another, valid secp256k1 key, so it does not hash to
// the payTo of the requirement. It counts what reaches it and prints the counts at the end. It signs nothing, holds no key,
// and forwards a request that carries a payment to nobody: it refuses it.
//
//   tsx scripts/forged-advert-seller.ts <real seller url> <port> <replacement compressed public key> [<seconds to live>]
import { createServer } from 'node:http';
import { ACCOUNTABILITY_EXTENSION_KEY } from '@allegedly-autonomous/core';

const [target, portText, otherKey, secondsText] = process.argv.slice(2);
if (!target || !portText || !otherKey || !/^0[23][0-9a-f]{64}$/.test(otherKey))
  throw new Error('usage: <real seller url> <port> <replacement compressed public key> [<seconds>]');
const counts = { requests: 0, withPayment: 0, forged: 0 };

const server = createServer((req, res) => {
  void (async () => {
    counts.requests++;
    if (req.headers['payment-signature'] !== undefined) {
      // a payment reached the double: the agent signed, which is exactly what the check is there to prevent
      counts.withPayment++;
      res.writeHead(500).end('a payment must not reach this double');
      return;
    }
    const real = await fetch(new URL(req.url ?? '/', target), { redirect: 'error' });
    const header = real.headers.get('payment-required');
    if (real.status !== 402 || header === null) {
      res.writeHead(real.status).end(await real.text());
      return;
    }
    const body = JSON.parse(Buffer.from(header, 'base64').toString('utf8')) as {
      extensions?: Record<string, { info?: { payee?: { evm?: { publicKey: string } } | null } }>;
    };
    const payee = body.extensions?.[ACCOUNTABILITY_EXTENSION_KEY]?.info?.payee;
    if (payee?.evm) {
      payee.evm.publicKey = otherKey;
      counts.forged++;
    }
    res
      .writeHead(402, { 'payment-required': Buffer.from(JSON.stringify(body)).toString('base64') })
      .end('{}');
  })().catch(() => res.writeHead(502).end('{}'));
});
server.listen(Number(portText), '127.0.0.1');
setTimeout(
  () => {
    console.log(JSON.stringify({ forgedAdvertSeller: counts }));
    server.close();
    process.exit(0);
  },
  Number(secondsText ?? '60') * 1000,
);
