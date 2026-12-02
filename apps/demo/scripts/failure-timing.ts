// Times how long the reader takes to give up on a real closed port and on a real server that accepts a connection and never
// answers (the deadline), a few times each. Local sockets only: nothing leaves this machine.
//   tsx scripts/failure-timing.ts [trials]
import { createServer, type Server } from 'node:net';
import { GrpcWebChainReader } from '@allegedly-autonomous/core';

const trials = Number(process.argv[2] ?? '5');
const listen = (
  handler?: (socket: import('node:net').Socket) => void,
): Promise<{ server: Server; port: number }> =>
  new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as { port: number }).port }),
    );
  });

const closed = await listen();
const closedPort = closed.port;
await new Promise<void>((resolve) => closed.server.close(() => resolve()));
const hung = await listen(() => undefined);

const time = async (port: number, deadlineMs: number): Promise<{ ms: number; kind: string }> => {
  const reader = new GrpcWebChainReader({ baseUrl: 'http://127.0.0.1', port, deadlineMs });
  const started = performance.now();
  const error = await reader.genesisHash().then(
    () => undefined,
    (e: unknown) => e,
  );
  return {
    ms: Math.round(performance.now() - started),
    kind: (error as { kind?: string } | undefined)?.kind ?? 'none',
  };
};

for (let i = 0; i < trials; i++) {
  console.log(
    JSON.stringify({
      trial: i,
      closedPort: await time(closedPort, 5000),
      hungServer: await time(hung.port, 1000),
    }),
  );
}
hung.server.close();
process.exit(0);
