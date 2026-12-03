import { parseArgs } from 'node:util';
import {
  parseJsonLines,
  verifyAnchorsOffline,
  verifyAnchorsOnline,
  verifyReceiptLog,
  type ReceiptLogEntry,
} from '@allegedly-autonomous/core';
import { EXIT, LIMITS, UsageError, readLimited, type Command } from '../command.js';

const USAGE = `allegedly log verify <log> [--anchors <file>] [--online] [--json]

Verifies a seller's receipt log: an append-only file, one JSON entry per line, each holding a receipt id and the hash of the
entry before it. It checks the chain of hashes, that the seqs run without a gap, that every receipt id is well formed, that a
settlement names a receipt logged before it. The FIRST entry that breaks is named.

With --anchors <file> (the seller's anchors file: one JSON anchor per line) every anchor's head must be the hash of the log's entry
at the anchor's seq. With --online each anchor transaction is also read from the node: it must be finalized, sent by the account the
anchor names, and carry exactly the claimed seller, seq and head.

What it shows: the entries up to each anchor existed in this order by the block of that anchor, and were not changed or reordered
after. What it does NOT show: that the log is complete. A seller can leave a receipt out before it logs it; the paying agent's own
log and \`allegedly audit\` are what catch that. Node answers are not signed, so --online is only as good as the node it reads.
Exit code 0 means every check passed, 1 means one failed, 2 means bad usage.`;

interface Line {
  name: string;
  result: 'pass' | 'fail' | 'skip';
  detail: string;
}

export const logCommand: Command = {
  name: 'log',
  summary: "Verify a seller's hash-chained receipt log and its anchors",
  usage: USAGE,
  async run(args, ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        allowPositionals: true,
        options: {
          anchors: { type: 'string' },
          online: { type: 'boolean' },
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
    if (positionals[0] !== 'verify' || positionals.length !== 2)
      throw new UsageError('usage: allegedly log verify <log> [options]');
    if (values.online === true && values.anchors === undefined)
      throw new UsageError('--online reads the anchors, so it needs --anchors <file>');
    const lines: Line[] = [];
    const path = positionals[1]!;
    const logText = await readLimited(ctx, path, 'the log', LIMITS.logBytes);
    const parsedLog = parseJsonLines(logText);
    let entries: ReceiptLogEntry[] = [];
    if (!parsedLog.ok) {
      lines.push({ name: 'log.chain', result: 'fail', detail: `line ${parsedLog.line + 1} is not JSON` });
    } else {
      const verified = verifyReceiptLog(parsedLog.values);
      if (!verified.ok) {
        lines.push({
          name: 'log.chain',
          result: 'fail',
          detail: `entry ${verified.break.seq ?? `at position ${verified.break.index + 1}`} is the first that breaks: ${verified.break.reason}`,
        });
      } else {
        entries = parsedLog.values as ReceiptLogEntry[];
        lines.push({
          name: 'log.chain',
          result: 'pass',
          detail:
            verified.head === null
              ? 'the log is empty'
              : `${verified.count} entries form an unbroken chain from the first prev (64 zeros) to seq ${verified.head.seq}, head ${verified.head.hash}`,
        });
      }
    }
    if (values.anchors !== undefined) {
      if (lines[0]!.result === 'fail') {
        lines.push({
          name: 'anchors',
          result: 'skip',
          detail: 'the log itself does not verify, so its anchors are not checked against it',
        });
      } else {
        const anchorsText = await readLimited(ctx, values.anchors, 'the anchors file', LIMITS.logBytes);
        const anchors = parseJsonLines(anchorsText);
        if (!anchors.ok) {
          lines.push({
            name: 'anchors.offline',
            result: 'fail',
            detail: `line ${anchors.line + 1} of the anchors file is not JSON`,
          });
        } else {
          const problem = verifyAnchorsOffline(entries, anchors.values);
          lines.push(
            problem === null
              ? {
                  name: 'anchors.offline',
                  result: 'pass',
                  detail: `${anchors.values.length} anchors: each head is the hash of the log's entry at its seq`,
                }
              : {
                  name: 'anchors.offline',
                  result: 'fail',
                  detail: `anchor ${problem.index + 1} (seq ${problem.seq ?? '?'}) is the first that breaks: ${problem.reason}`,
                },
          );
          if (values.online === true && problem === null) {
            try {
              const online = await verifyAnchorsOnline(entries, anchors.values, ctx.makeReader(ctx.env));
              lines.push(
                online === null
                  ? {
                      name: 'anchors.online',
                      result: 'pass',
                      detail: `${anchors.values.length} anchor transactions are finalized, sent by the seller account they name, and carry exactly the claimed seq and head`,
                    }
                  : {
                      name: 'anchors.online',
                      result: 'fail',
                      detail: `anchor ${online.index + 1} (seq ${online.seq ?? '?'}) is the first that breaks: ${online.reason}`,
                    },
              );
            } catch (error) {
              lines.push({
                name: 'anchors.online',
                result: 'fail',
                detail: `the anchors could not be read from the node (${error instanceof Error ? error.message.slice(0, 100) : 'error'})`,
              });
            }
          } else if (values.online === true) {
            lines.push({
              name: 'anchors.online',
              result: 'skip',
              detail: 'the offline anchor check failed first',
            });
          }
        }
      }
    }
    const ok = lines.every((l) => l.result !== 'fail');
    if (values.json) ctx.stdout(`${JSON.stringify({ ok, checks: lines }, null, 2)}\n`);
    else {
      const width = Math.max(...lines.map((l) => l.name.length));
      ctx.stdout(
        `${lines.map((l) => `  ${l.result.toUpperCase().padEnd(4)}  ${l.name.padEnd(width)}  ${l.detail}`).join('\n')}\nresult: ${ok ? 'PASS' : 'FAIL'}\n`,
      );
    }
    return ok ? EXIT.ok : EXIT.refused;
  },
};
