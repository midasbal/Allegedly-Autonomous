// Makes a COPY of a seller's real data directory in which one receipt is gone: the receipt line and its settlement addendum are
// deleted from the copy's store, and the receipt's entries are deleted from the copy's receipt log, which is then chained again
// from where the deletion was (what a dishonest seller would have to do for its log to still verify). The original is only
// read, never written. The copy is what a seller that left a receipt out would hold; running a seller on it and auditing the
// paying agent's log against it shows the omission.
//
//   tsx scripts/omit-receipt.ts <original data dir> <copy data dir> <receipt id>
import { cp, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildChainEntry, parseJsonLines, type ReceiptLogEntry } from '@allegedly-autonomous/core';
import { RECEIPT_LOG_FILE, RECEIPTS_FILE } from '@allegedly-autonomous/core/node';

const [original, copy, id] = process.argv.slice(2);
if (!original || !copy || !id || !/^[0-9a-f]{64}$/.test(id))
  throw new Error('usage: <original data dir> <copy data dir> <receipt id>');
if ((await stat(original)).isDirectory() === false) throw new Error('the original is not a directory');
await mkdir(copy, { recursive: true, mode: 0o700 });
if ((await realpath(copy)) === (await realpath(original)))
  throw new Error('the copy must not be the original');
if ((await stat(join(copy, 'receipts')).catch(() => null)) !== null)
  throw new Error('the copy already holds data: use a new directory');
await cp(original, copy, { recursive: true });

const storeDir = join(copy, 'receipts');
const receiptsPath = join(storeDir, RECEIPTS_FILE);
const lines = (await readFile(receiptsPath, 'utf8')).split('\n').filter((l) => l !== '');
const kept = lines.filter((line) => {
  const parsed = JSON.parse(line) as { kind: string; receipt?: { id: string }; id?: string };
  return !(parsed.kind === 'receipt' ? parsed.receipt?.id === id : parsed.id === id);
});
if (kept.length === lines.length) throw new Error('that receipt is not in the copy');
await writeFile(receiptsPath, `${kept.join('\n')}\n`);

const logPath = join(storeDir, RECEIPT_LOG_FILE);
const parsedLog = parseJsonLines(await readFile(logPath, 'utf8'));
if (!parsedLog.ok) throw new Error('the log of the copy is not JSON');
const before = parsedLog.values as ReceiptLogEntry[];
const remaining = before.filter((e) => e.receiptId !== id);
// chained again from the first deleted entry: what the entries after it would have to look like for the log to still verify
const rebuilt: ReceiptLogEntry[] = [];
for (const entry of remaining) {
  const { seq: _s, prev: _p, hash: _h, ...fields } = entry;
  const prev = rebuilt[rebuilt.length - 1];
  rebuilt.push(
    buildChainEntry(
      fields,
      prev === undefined ? '1' : String(BigInt(prev.seq) + 1n),
      prev === undefined ? '0'.repeat(64) : prev.hash,
    ) as ReceiptLogEntry,
  );
}
await writeFile(logPath, `${rebuilt.map((e) => JSON.stringify(e)).join('\n')}\n`);
console.log(
  JSON.stringify({
    copy,
    removedReceiptLines: lines.length - kept.length,
    removedLogEntries: before.length - remaining.length,
    logEntriesBefore: before.length,
    logEntriesAfter: rebuilt.length,
    originalTouched: false,
  }),
);
process.exit(0);
