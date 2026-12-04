// The MCP server for tests: the real server and the real stdio transport, with a recorded or constructed chain behind it.
//   node --import tsx fixture-server.ts '<scenario json>'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { LIMITS } from '../../src/limits.js';
import { createMcpServer } from '../../src/server.js';
import { depsFor, type Scenario } from './scenarios.js';

const scenario = JSON.parse(process.argv[2] ?? '{"kind":"none"}') as Scenario;
const server = createMcpServer(
  depsFor(scenario),
  scenario.deadlineMs !== undefined ? { callDeadlineMs: scenario.deadlineMs } : {},
);
server.server.onclose = () => process.exit(0);
await server.connect(
  new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: LIMITS.messageBytes }),
);
