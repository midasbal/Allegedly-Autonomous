// Read only: asks each endpoint the question a browser asks before a gRPC-web call from a page, a CORS preflight with an
// Origin, and reports the answer. It shows whether a page could call the endpoint at all. One OPTIONS request each.
//   tsx scripts/cors-probe.ts <url> [<url> ...]      for example https://grpc.testnet.concordium.com:20000
const origin = 'https://example.org';
for (const url of process.argv.slice(2)) {
  const target = `${url.replace(/\/$/, '')}/concordium.v2.Queries/GetConsensusInfo`;
  try {
    const response = await fetch(target, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-grpc-web,x-user-agent',
      },
      signal: AbortSignal.timeout(8000),
    });
    const h = (name: string): string => response.headers.get(name) ?? '(none)';
    console.log(
      `${url}: status ${response.status}, allow-origin ${h('access-control-allow-origin')}, allow-methods ${h('access-control-allow-methods')}, allow-headers ${h('access-control-allow-headers')}`,
    );
  } catch (error) {
    console.log(`${url}: failed (${error instanceof Error ? error.message : String(error)})`);
  }
}
