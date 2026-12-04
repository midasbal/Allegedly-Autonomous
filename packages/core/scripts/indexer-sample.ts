// Read only. Fetches ONE page of the public agent registry indexer (counted and paced by hosted.ts) and writes it to a file, so a
// survey can be made from it without asking again.
//   node --import tsx scripts/indexer-sample.ts <testnet|mainnet> <out file> [limit] [offset]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { INDEXER_BASE, hostedRequest, requestsMade } from './hosted.js';

const [networkArg, out, limitArg, offsetArg] = process.argv.slice(2);
const network = networkArg === 'mainnet' ? 'mainnet' : 'testnet';
if (out === undefined) throw new Error('give an output file');
const limit = Number(limitArg ?? '50');
const offset = Number(offsetArg ?? '0');
const url = `${INDEXER_BASE}/agents?network=${network}&limit=${limit}&offset=${offset}`;
const answer = await hostedRequest(`indexer agents ${network} offset ${offset}`, url, {
  headers: { accept: 'application/json' },
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, answer.text);
console.log(
  `status ${answer.status}, ${answer.text.length} bytes, written to ${out}; hosted requests so far: ${requestsMade()}`,
);
