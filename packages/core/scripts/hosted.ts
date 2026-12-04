// The only way these scripts talk to Concordium's hosted services (the Agent Registry MCP service and its indexer). Read only, and
// limited here: at most one request per second, and at most MAX_REQUESTS in all, counted in a file so the limit holds across runs.
// Every request is logged (time, method, URL without a query secret, status): there are no secrets in these requests, only public
// chain data. The log is the evidence of how many requests were made.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const MAX_REQUESTS = 200;
export const MIN_GAP_MS = 1100;
/** The request log, and with it the count: AA_HOSTED_LOG, default ./evidence-out/hosted-requests.jsonl. */
export const LOG_PATH = process.env['AA_HOSTED_LOG'] ?? resolve('evidence-out/hosted-requests.jsonl');

export const MCP_BASE = 'https://agent-registry-mcp.concordium.com';
export const INDEXER_BASE = 'https://agent-registry-indexer.concordium.com';

export function requestsMade(): number {
  if (!existsSync(LOG_PATH)) return 0;
  // each request has a line before it ("label") and a line after it ("status"): count the requests, not the lines
  return readFileSync(LOG_PATH, 'utf8')
    .split('\n')
    .filter((l) => l.includes('"label"')).length;
}

let last = 0;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface HostedAnswer {
  status: number;
  headers: Headers;
  text: string;
}

/** One request to a hosted service, paced and counted. It refuses once the budget is spent. */
export async function hostedRequest(
  label: string,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<HostedAnswer> {
  if (!/^https:\/\/agent-registry-(mcp|indexer)\.concordium\.com\//.test(url))
    throw new Error('not a hosted Concordium service URL');
  const made = requestsMade();
  if (made >= MAX_REQUESTS)
    throw new Error(`the hosted request budget is spent (${made} of ${MAX_REQUESTS})`);
  const wait = last + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  mkdirSync(dirname(LOG_PATH), { recursive: true, mode: 0o700 });
  // the line is written before the request, so a request that hangs still counts
  appendFileSync(
    LOG_PATH,
    `${JSON.stringify({ n: made + 1, at: new Date().toISOString(), label, method: init.method ?? 'GET', url })}\n`,
  );
  last = Date.now();
  const response = await fetch(url, {
    method: init.method ?? 'GET',
    ...(init.headers ? { headers: init.headers } : {}),
    ...(init.body !== undefined ? { body: init.body } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  appendFileSync(
    LOG_PATH,
    `${JSON.stringify({ n: made + 1, status: response.status, bytes: text.length })}\n`,
  );
  return { status: response.status, headers: response.headers, text };
}

/** A JSON-RPC session with the hosted MCP service: two requests to open it, then one per call. */
export class HostedMcp {
  private session: string | undefined;
  private id = 0;

  private async rpc(label: string, method: string, params: unknown, notify = false): Promise<unknown> {
    const answer = await hostedRequest(label, `${MCP_BASE}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(this.session ? { 'mcp-session-id': this.session } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id: ++this.id }), method, params }),
    });
    this.session = answer.headers.get('mcp-session-id') ?? this.session;
    if (notify) return null;
    const data = answer.text.startsWith('{')
      ? answer.text
      : (answer.text.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5);
    if (answer.status !== 200) throw new Error(`hosted MCP ${answer.status}`);
    return JSON.parse(data);
  }

  async open(): Promise<void> {
    await this.rpc('mcp initialize', 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'generic-client', version: '1' },
    });
    await this.rpc('mcp initialized', 'notifications/initialized', {}, true);
  }

  /** The tools the service lists, with their input schemas. One request. */
  async listTools(): Promise<unknown> {
    return this.rpc('mcp tools/list', 'tools/list', {});
  }

  /** Calls one tool and returns its parsed JSON text content (or the error object the service returned). */
  async call(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; value: unknown }> {
    const out = (await this.rpc(`mcp ${tool}`, 'tools/call', { name: tool, arguments: args })) as {
      result?: { content?: { type: string; text?: string }[]; isError?: boolean };
      error?: unknown;
    };
    if (out.error !== undefined) return { ok: false, value: out.error };
    const text = out.result?.content?.find((c) => c.type === 'text')?.text ?? '';
    let value: unknown = text;
    try {
      value = JSON.parse(text);
    } catch {
      // not JSON: keep the text
    }
    return { ok: out.result?.isError !== true, value };
  }
}
