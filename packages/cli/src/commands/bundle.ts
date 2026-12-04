import { parseArgs } from 'node:util';
import { privateKeyToAccount } from 'viem/accounts';
import {
  buildBundle,
  createSettlementChecker,
  parseAnchorRecord,
  parseJsonLines,
  parseRelationship,
  recorderFromAccount,
  verifyBundleOffline,
  verifyBundleOnline,
  type AgentLogEntry,
  type AnchorRecord,
  type BundleReport,
  type Hex,
  type ReceiptLogEntry,
  type Recorder,
} from '@allegedly-autonomous/core';
import { readReceiptStoreDir } from '@allegedly-autonomous/core/node';
import { EXIT, LIMITS, UsageError, readJson, readLimited, type Command } from '../command.js';
import type { CliContext } from '../context.js';

const USAGE = `allegedly bundle --relationship <payer key | payer address | account | agent token> --seller-data <dir> [--agent-log <file>] --out <file>
allegedly bundle verify <file> [--online] [--evm-rpc <url>] [--no-recorder-check] [--json]

Builds, or verifies, a dispute case file for ONE relationship (the payer key or address, a Concordium account, or an agent token).
Building collects, from a copy of a seller's data directory, the receipts of the relationship that are safe to publish (a receipt
with a live authorization is NEVER included, and the count held back is written in the manifest), the segment of the seller's receipt
log that covers them with the anchors in it, and, with --agent-log, the agent's own log entries around those payments. A manifest
holds the SHA-256 of every part and is signed by the recorder key (AA_RECORDER_KEY_FILE) under the prefix
allegedly-autonomous/bundle/v1:, which no receipt signature can be mistaken for.

For an account, the receipts collected are those where the account is the payer or the owner of the agent the payment
resolved to. A receipt where the account only received the payment, sponsored it, or is named by a mandate or a pin is not
part of the bundle.

Verifying OFFLINE checks that the bundle is self-consistent: the manifest signature, every part's hash, every receipt's id and
recorder signature, the log segment's chain, and that every receipt is in the segment. It does NOT check the chain. With --online
it also replays every receipt against the chain and reads every anchor transaction from a node; node answers are not signed, so that
is only as good as the node you point it at.
Exit code 0 means no check failed, 1 means one failed, 2 means bad usage.`;

async function loadRecorder(ctx: CliContext): Promise<Recorder> {
  const keyFile = ctx.env['AA_RECORDER_KEY_FILE'];
  if (!keyFile) throw new UsageError('set AA_RECORDER_KEY_FILE: the manifest is signed by the recorder key');
  let key: string;
  try {
    key = (await ctx.readText(keyFile, LIMITS.keyFileBytes)).trim();
  } catch {
    throw new UsageError('AA_RECORDER_KEY_FILE is set but the file cannot be read');
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(key))
    throw new UsageError('the recorder key file must contain one 0x-prefixed 32-byte hex key');
  try {
    return recorderFromAccount(privateKeyToAccount(key as Hex));
  } catch {
    throw new UsageError('the recorder key file does not hold a valid secp256k1 key');
  }
}

function formatBundleReport(report: BundleReport): string {
  const width = Math.max(...report.checks.map((c) => c.name.length));
  const lines = report.checks.map(
    (c) => `  ${c.result.toUpperCase().padEnd(4)}  ${c.name.padEnd(width)}  ${c.detail}`,
  );
  return `${[...lines, `scope: ${report.scope}`, `result: ${report.ok ? 'PASS' : 'FAIL'}`].join('\n')}\n`;
}

export const bundleCommand: Command = {
  name: 'bundle',
  summary:
    'Build or verify a dispute case file: receipts, the log segment with its anchors, and the agent log',
  usage: USAGE,
  async run(args, ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        allowPositionals: true,
        options: {
          relationship: { type: 'string' },
          'seller-data': { type: 'string' },
          'agent-log': { type: 'string' },
          out: { type: 'string' },
          online: { type: 'boolean' },
          'evm-rpc': { type: 'string' },
          'no-recorder-check': { type: 'boolean' },
          json: { type: 'boolean' },
          help: { type: 'boolean' },
        },
      });
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    const { values, positionals } = parsed;
    if (values.help) {
      ctx.stdout(`${USAGE}\n`);
      return EXIT.ok;
    }

    if (positionals[0] === 'verify') {
      if (positionals.length !== 2) throw new UsageError('usage: allegedly bundle verify <file> [--online]');
      const bundle = await readJson(ctx, positionals[1]!, 'the bundle', LIMITS.bundleBytes);
      let report: BundleReport;
      if (values.online === true) {
        const rpc = values['evm-rpc'] ?? ctx.env['AA_EVM_RPC_URL'];
        report = await verifyBundleOnline(bundle, {
          reader: ctx.makeReader(ctx.env),
          replayOptions: {
            recorderAccountability: values['no-recorder-check'] !== true,
            ...(rpc ? { settlementChecker: createSettlementChecker(rpc) } : {}),
          },
        });
      } else {
        report = await verifyBundleOffline(bundle);
      }
      ctx.stdout(values.json ? `${JSON.stringify(report, null, 2)}\n` : formatBundleReport(report));
      return report.ok ? EXIT.ok : EXIT.refused;
    }

    if (positionals.length !== 0)
      throw new UsageError('usage: allegedly bundle --relationship ... --seller-data <dir> --out <file>');
    if (values.relationship === undefined || values['seller-data'] === undefined || values.out === undefined)
      throw new UsageError('--relationship, --seller-data and --out are required');
    const relationship = parseRelationship(values.relationship);
    if (relationship === null)
      throw new UsageError(
        'the relationship is not a payer address, a compressed payer key, a Concordium account or an agent token',
      );
    const recorder = await loadRecorder(ctx);
    let store;
    try {
      store = await readReceiptStoreDir(values['seller-data']);
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    if (store.logEntries === null)
      throw new UsageError(
        'this seller keeps no receipt log (receipt-log.jsonl): there is nothing to bundle',
      );
    const anchors: AnchorRecord[] = [];
    for (const raw of store.anchors) {
      const anchor = parseAnchorRecord(raw);
      if (anchor === null) throw new UsageError('the seller anchors file holds a line that is not an anchor');
      anchors.push(anchor);
    }
    let agentEntries: AgentLogEntry[] | undefined;
    if (values['agent-log'] !== undefined) {
      const text = await readLimited(ctx, values['agent-log'], 'the agent log', LIMITS.logBytes);
      const lines = parseJsonLines(text);
      if (!lines.ok) throw new UsageError(`the agent log is not valid: line ${lines.line + 1} is not JSON`);
      agentEntries = lines.values as AgentLogEntry[];
    }
    let result;
    try {
      result = await buildBundle({
        relationship,
        receipts: store.receipts,
        logEntries: store.logEntries as ReceiptLogEntry[],
        anchors,
        ...(agentEntries ? { agentEntries } : {}),
        recorder,
        nowUnix: Math.floor((ctx.now?.() ?? new Date()).getTime() / 1000),
      });
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    try {
      await ctx.writeText(values.out, `${JSON.stringify(result.bundle, null, 2)}\n`, { exclusive: true });
    } catch {
      throw new UsageError(`could not write ${values.out} (it must not exist already)`);
    }
    const m = result.bundle.manifest;
    ctx.stdout(
      `${[
        `wrote ${values.out}`,
        `relationship ${m.relationship.kind} ${m.relationship.value}`,
        `receipts ${result.bundle.receipts.length} (held back, with a live authorization: ${result.heldBack})`,
        m.log === null
          ? 'log segment none'
          : `log segment ${m.log.fromSeq} to ${m.log.toSeq}, ${m.log.anchored ? 'covered by an anchor' : 'NOT covered by any anchor'}, ${result.bundle.log?.anchors.length ?? 0} anchors in it`,
        m.agentLog === null
          ? 'agent log none'
          : `agent log entries ${m.agentLog.fromSeq} to ${m.agentLog.toSeq}`,
        `manifest signed by ${m.recorder.address}`,
      ].join('\n')}\n`,
    );
    return EXIT.ok;
  },
};
