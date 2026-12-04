// Read only. Opens one session with the hosted Agent Registry MCP service and writes its tool list (names and input schemas) to a
// file. Three counted requests: initialize, initialized, tools/list.
//   node --import tsx scripts/hosted-tools.ts <out file>
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { HostedMcp, requestsMade } from './hosted.js';

const out = process.argv[2];
if (out === undefined) throw new Error('give an output file');
const mcp = new HostedMcp();
await mcp.open();
const tools = await mcp.listTools();
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(tools, null, 1)}\n`);
console.log(`written to ${out}; hosted requests so far: ${requestsMade()}`);
