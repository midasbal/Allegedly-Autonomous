// Test support: a raw JSON-RPC driver for a stdio MCP server, with no SDK client in between. It keeps EVERY byte the server wrote to
// stdout, so a test can say that stdout held protocol messages and nothing else.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export interface RawSession {
  /** Sends one JSON-RPC message (one line). */
  send(message: Record<string, unknown>): void;
  /** Waits for the response with this id and returns it. */
  response(id: number, timeoutMs?: number): Promise<Record<string, unknown>>;
  /** Everything the server has written to stdout so far, as text. */
  stdout(): string;
  /** What the server has written to stderr (diagnostics are allowed there). */
  stderr(): string;
  /** Ends the server's stdin, waits for it to exit and returns what stdout then held in all. */
  finish(): Promise<string>;
  kill(): void;
}

export function startRaw(command: string, args: string[], cwd: string): RawSession {
  const child: ChildProcessWithoutNullStreams = spawn(command, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env['PATH'] ?? '' },
  });
  let out = '';
  let err = '';
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  const seen = new Map<number, Record<string, unknown>>();
  let consumed = 0;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    out += chunk;
    // look at complete lines only, and hand a response to whoever waits for its id
    let newline = out.indexOf('\n', consumed);
    while (newline !== -1) {
      const line = out.slice(consumed, newline);
      consumed = newline + 1;
      try {
        const message = JSON.parse(line) as Record<string, unknown>;
        const id = message['id'];
        if (typeof id === 'number') {
          seen.set(id, message);
          waiting.get(id)?.(message);
        }
      } catch {
        // a line that is not JSON is caught by the test, which reads stdout() whole
      }
      newline = out.indexOf('\n', consumed);
    }
  });
  child.stderr.on('data', (chunk: string) => void (err += chunk));
  const exited = new Promise<void>((resolve) => child.on('close', () => resolve()));
  return {
    send: (message) => void child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`),
    response: (id, timeoutMs = 60_000) =>
      new Promise((resolve, reject) => {
        const have = seen.get(id);
        if (have !== undefined) return resolve(have);
        const timer = setTimeout(() => reject(new Error(`no response to ${id}`)), timeoutMs);
        waiting.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
      }),
    stdout: () => out,
    stderr: () => err,
    finish: async () => {
      child.stdin.end();
      await exited;
      return out;
    },
    kill: () => void child.kill('SIGKILL'),
  };
}
