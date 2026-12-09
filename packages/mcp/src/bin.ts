#!/usr/bin/env node
// allegedly-mcp: the read-only MCP server over stdio. Nothing is written to stdout except protocol messages; diagnostics go to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readerFromEnv, type ChainReader, type ConfiguredNetworkName } from '@allegedly-autonomous/core';
import { createCardFetcher } from '@allegedly-autonomous/core/node';
import { LIMITS } from './limits.js';
import { createMcpServer } from './server.js';

const readers = new Map<ConfiguredNetworkName, ChainReader>();
const reader = (network: ConfiguredNetworkName): ChainReader => {
  let found = readers.get(network);
  if (found === undefined) {
    // endpoints, deadline and cross-check come from the operator's environment (AA_CONCORDIUM_ENDPOINTS and the others), never from a tool call
    found = readerFromEnv(process.env, network);
    readers.set(network, found);
  }
  return found;
};

const rpc = process.env['AA_EVM_RPC_URL'];
const server = createMcpServer({
  reader,
  fetchCard: createCardFetcher(),
  nowUnix: () => Math.floor(Date.now() / 1000),
  ...(rpc !== undefined && rpc !== '' ? { settlementRpcUrl: rpc } : {}),
});
// a message above the limit makes the transport close itself: the process ends then, so the client sees the connection close
// instead of waiting for an answer that will not come
server.server.onclose = () => process.exit(0);
await server.connect(
  new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: LIMITS.messageBytes }),
);
process.stderr.write('allegedly-mcp: ready (read-only, stdio)\n');
