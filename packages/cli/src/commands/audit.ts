import { parseArgs } from 'node:util';
import {
  auditAgentEntries,
  networkByGenesis,
  parseJsonLines,
  replay,
  verifyAgentLog,
  type AgentLogEntry,
  type AnyReceipt,
  type AuditReport,
  type ChainReader,
  type ConfiguredNetworkName,
} from '@allegedly-autonomous/core';
import { EXIT, LIMITS, UsageError, readLimited, type Command } from '../command.js';

const USAGE = `allegedly audit --agent-log <file> --seller <origin> [--online] [--no-recorder-check] [--json]

Holds a paying agent's own log against one seller's receipts. The agent wrote an entry for every payment attempt before it returned,
with the receipt id and the settlement transaction the seller's response named. For each entry of THIS seller that has a receipt
id, the audit asks the seller for the receipt (GET <origin>/receipts/<id>) and checks that it exists, is well formed, is signed by
its recorder, and agrees with the entry: the payer, the payee, the amount, the asset, the rail and the settlement transaction.
With --online it also replays the receipt against the chain (with the recorder's own accountability, unless --no-recorder-check).

It reports, per entry: ok; pending (the receipt exists and agrees and is held back while its authorization is live: not missing);
OMISSION (a settled payment the seller has no receipt for); missing_receipt; disagrees; invalid_receipt; not_replayable;
unreachable (the seller could not be asked: nothing is said); no_payment (the agent made none).
The agent's own log is verified first (its chain of hashes). Exit code 0 means no entry is bad, 1 means one is, 2 means bad usage.`;

function originOf(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new UsageError(
      '--seller must be an origin such as https://seller.example or http://127.0.0.1:4021',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new UsageError('--seller must be an http or https origin');
  return url.origin;
}

export function formatAudit(report: AuditReport, online: boolean): string {
  const lines = report.findings.map(
    (f) =>
      `  ${f.status.toUpperCase().padEnd(15)} entry ${f.seq}  ${f.receiptId === null ? 'no receipt id' : `receipt ${f.receiptId.slice(0, 16)}...`}${f.settlementTx === null ? '' : `  settled ${f.settlementTx.slice(0, 18)}...`}  ${f.detail}`,
  );
  const counts = Object.entries(report.counts)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  return `${[
    `seller ${report.seller}: ${report.entriesForSeller} of ${report.entries} agent entries are for this seller${online ? '' : ' (offline: the receipts were not replayed against the chain)'}`,
    ...(report.entriesForSeller === 0
      ? [
          `NOTHING WAS AUDITED: no entry of the agent log names ${report.seller} as its seller (an entry names the origin the agent called, exactly as written: scheme, host and port). An audit that looked at nothing shows nothing, so it does not pass.`,
        ]
      : []),
    ...lines,
    `counts: ${counts === '' ? 'none' : counts}`,
    `result: ${report.ok ? 'PASS' : 'FAIL'}`,
  ].join('\n')}\n`;
}

export const auditCommand: Command = {
  name: 'audit',
  summary: "Hold a paying agent's own log against a seller's receipts and flag an omission",
  usage: USAGE,
  async run(args, ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        allowPositionals: true,
        options: {
          'agent-log': { type: 'string' },
          seller: { type: 'string' },
          online: { type: 'boolean' },
          'no-recorder-check': { type: 'boolean' },
          json: { type: 'boolean' },
          help: { type: 'boolean' },
        },
      });
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    const { values } = parsed;
    if (values.help) {
      ctx.stdout(`${USAGE}\n`);
      return EXIT.ok;
    }
    if (values['agent-log'] === undefined || values.seller === undefined)
      throw new UsageError('--agent-log <file> and --seller <origin> are required');
    const origin = originOf(values.seller);
    const text = await readLimited(ctx, values['agent-log'], 'the agent log', LIMITS.logBytes);
    const lines = parseJsonLines(text);
    if (!lines.ok) {
      ctx.stderr(`the agent log is not valid: line ${lines.line + 1} is not JSON\n`);
      return EXIT.refused;
    }
    const verified = verifyAgentLog(lines.values);
    if (!verified.ok) {
      ctx.stderr(
        `the agent log does not verify: entry ${verified.break.seq ?? `at position ${verified.break.index + 1}`} breaks it (${verified.break.reason}). Nothing was audited.\n`,
      );
      return EXIT.refused;
    }
    const doFetch = ctx.fetch ?? globalThis.fetch;
    const readers = new Map<string, ChainReader>();
    const readerFor = (receipt: AnyReceipt): ChainReader => {
      const genesis = (receipt.body as { chain?: { genesisHash?: unknown } | null }).chain?.genesisHash;
      const name: ConfiguredNetworkName | undefined =
        typeof genesis === 'string' ? networkByGenesis(genesis)?.name : undefined;
      const key = name ?? 'default';
      let reader = readers.get(key);
      if (reader === undefined) {
        reader = ctx.makeReader(ctx.env, name);
        readers.set(key, reader);
      }
      return reader;
    };
    const report = await auditAgentEntries(lines.values as AgentLogEntry[], {
      origin,
      nowUnix: Math.floor((ctx.now?.() ?? new Date()).getTime() / 1000),
      fetchReceipt: async (id) => {
        const response = await doFetch(`${origin}/receipts/${id}`, {
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        if (response.status !== 200) return { status: response.status };
        const body = await response.text();
        if (body.length > LIMITS.receiptBytes) return { status: 502 };
        try {
          return { status: 200, json: JSON.parse(body) as unknown };
        } catch {
          return { status: 502 };
        }
      },
      ...(values.online === true
        ? {
            replay: async (receipt: AnyReceipt) => {
              const result = await replay(receipt, {
                reader: readerFor(receipt),
                recorderAccountability: values['no-recorder-check'] !== true,
              });
              return {
                ok: result.ok,
                failed: result.checks.filter((c) => c.result === 'fail').map((c) => c.name),
              };
            },
          }
        : {}),
    });
    ctx.stdout(
      values.json ? `${JSON.stringify(report, null, 2)}\n` : formatAudit(report, values.online === true),
    );
    return report.ok ? EXIT.ok : EXIT.refused;
  },
};
