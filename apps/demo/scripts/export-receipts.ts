// Writes every receipt of a seller's receipt store to one JSON file each, named by the receipt id, so each can be replayed.
//
//   tsx scripts/export-receipts.ts <seller data dir> <output dir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileReceiptStore } from '@allegedly-autonomous/gate';

const [dataDir, out] = process.argv.slice(2);
if (!dataDir || !out) throw new Error('usage: export-receipts.ts <seller data dir> <output dir>');
mkdirSync(out, { recursive: true });
const store = await FileReceiptStore.open({ dir: join(dataDir, 'receipts') });
const all = await store.list({ limit: 1000 });
for (const { receipt } of all)
  writeFileSync(join(out, `${receipt.id}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(`wrote ${all.length} receipts to ${out}`);
await store.close();
process.exit(0);
