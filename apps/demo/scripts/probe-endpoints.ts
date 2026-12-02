// Read-only probe of Concordium node endpoints. For each candidate host and port it reports, in this order: DNS, whether
// a TLS handshake succeeds (with the ALPN protocol), whether a plaintext TCP connection opens, and the latency of a
// handful of gRPC calls over the transport that answered (gRPC over h2 with TLS, h2c plaintext, and gRPC-web). It makes
// at most 5 calls per candidate and no sustained load. Nothing is written or sent to any chain.
//
//   tsx scripts/probe-endpoints.ts host:port [host:port ...]
import { lookup } from 'node:dns/promises';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { credentials } from '@grpc/grpc-js';
import { ConcordiumGRPCWebClient } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';

const CALLS = 4;
const TIMEOUT_MS = 8000;

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => setTimeout(() => reject(new Error(`timeout after ${ms} ms`)), ms)),
  ]);

const text = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 120);

async function tlsProbe(host: string, port: number): Promise<string> {
  return withTimeout(
    new Promise<string>((resolve) => {
      const started = performance.now();
      const socket = tlsConnect({ host, port, servername: host, ALPNProtocols: ['h2', 'http/1.1'] }, () => {
        const cert = socket.getPeerCertificate();
        resolve(
          `tls ok in ${Math.round(performance.now() - started)} ms, alpn ${socket.alpnProtocol || 'none'}, ` +
            `${socket.getProtocol() ?? '?'}, authorized ${socket.authorized}, cn ${cert.subject?.CN ?? '?'}`,
        );
        socket.destroy();
      });
      socket.on('error', (error) => resolve(`tls failed: ${text(error)}`));
    }),
    TIMEOUT_MS,
  ).catch((error: unknown) => `tls failed: ${text(error)}`);
}

async function tcpProbe(host: string, port: number): Promise<string> {
  return withTimeout(
    new Promise<string>((resolve) => {
      const started = performance.now();
      const socket = netConnect({ host, port }, () => {
        resolve(`tcp open in ${Math.round(performance.now() - started)} ms`);
        socket.destroy();
      });
      socket.on('error', (error) => resolve(`tcp failed: ${text(error)}`));
    }),
    TIMEOUT_MS,
  ).catch((error: unknown) => `tcp failed: ${text(error)}`);
}

async function timeCalls(label: string, call: () => Promise<string>): Promise<string> {
  const times: number[] = [];
  let genesis = '';
  try {
    for (let i = 0; i < CALLS; i++) {
      const started = performance.now();
      genesis = await withTimeout(call(), TIMEOUT_MS);
      times.push(Math.round(performance.now() - started));
    }
    return `${label}: ok, genesis ${genesis.slice(0, 12)}, call ms [${times.join(', ')}]`;
  } catch (error) {
    return `${label}: failed after ${times.length} ok calls (${text(error)})`;
  }
}

for (const target of process.argv.slice(2)) {
  const [host, portText] = target.split(':');
  const port = Number(portText);
  if (host === undefined || !Number.isInteger(port)) throw new Error(`bad target ${target}`);
  console.log(`== ${target}`);
  try {
    const addresses = await lookup(host, { all: true });
    console.log(`  dns: ${addresses.map((a) => a.address).join(', ')}`);
  } catch (error) {
    console.log(`  dns: failed (${text(error)})`);
    continue;
  }
  const tls = await tlsProbe(host, port);
  console.log(`  ${tls}`);
  console.log(`  ${await tcpProbe(host, port)}`);
  if (tls.startsWith('tls ok')) {
    const node = new ConcordiumGRPCNodeClient(host, port, credentials.createSsl());
    console.log(
      `  ${await timeCalls('grpc over tls (node client)', async () => (await node.getConsensusStatus()).genesisBlock.toString())}`,
    );
    const web = new ConcordiumGRPCWebClient(`https://${host}`, port);
    console.log(
      `  ${await timeCalls('grpc-web over https', async () => (await web.getConsensusStatus()).genesisBlock.toString())}`,
    );
  } else {
    const node = new ConcordiumGRPCNodeClient(host, port, credentials.createInsecure());
    console.log(
      `  ${await timeCalls('grpc plaintext h2c (node client)', async () => (await node.getConsensusStatus()).genesisBlock.toString())}`,
    );
    const web = new ConcordiumGRPCWebClient(`http://${host}`, port);
    console.log(
      `  ${await timeCalls('grpc-web over http', async () => (await web.getConsensusStatus()).genesisBlock.toString())}`,
    );
  }
}
process.exit(0);
