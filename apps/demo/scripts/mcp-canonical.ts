// Read only: asks the hosted Agent Registry MCP service (https://agent-registry-mcp.concordium.com) for the canonical bytes a new
// wallet must sign for setAgentWallet, so they can be compared with the ones scripts/set-agent-wallet.ts builds. The service is a
// pure off-chain tool, holds no keys and sends nothing on chain. The only values sent are public chain data.
//
//   tsx scripts/mcp-canonical.ts list
//   tsx scripts/mcp-canonical.ts call <tool> '<json arguments>'
const BASE = process.env['AA_MCP_URL'] ?? 'https://agent-registry-mcp.concordium.com/mcp';
let session: string | undefined;
let id = 0;
async function rpc(method: string, params: unknown, notify = false): Promise<unknown> {
  const response = await fetch(BASE, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(session ? { 'mcp-session-id': session } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id: ++id }), method, params }),
  });
  session = response.headers.get('mcp-session-id') ?? session;
  const text = await response.text();
  if (notify) return null;
  // the answer is JSON, or a server-sent event whose data line is JSON
  const data = text.startsWith('{')
    ? text
    : (text.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5);
  if (!response.ok) throw new Error(`${response.status}: ${text.slice(0, 300)}`);
  return JSON.parse(data);
}

await rpc('initialize', {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: { name: 'generic-client', version: '1' },
});
await rpc('notifications/initialized', {}, true);
const [command, tool, args] = process.argv.slice(2);
if (command === 'list') {
  const listed = (await rpc('tools/list', {})) as {
    result: { tools: { name: string; inputSchema: unknown }[] };
  };
  for (const t of listed.result.tools)
    if (/wallet|canonical/.test(t.name)) console.log(t.name, JSON.stringify(t.inputSchema));
  console.log(`(${listed.result.tools.length} tools in all)`);
} else if (command === 'call' && tool) {
  const answer = (await rpc('tools/call', {
    name: tool,
    arguments: args ? JSON.parse(args) : {},
  })) as unknown;
  console.log(JSON.stringify(answer, null, 1).slice(0, 4000));
} else {
  console.error('usage: list | call <tool> <json>');
  process.exitCode = 2;
}
process.exit(process.exitCode ?? 0);
