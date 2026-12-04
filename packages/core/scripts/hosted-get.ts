// Read only. One counted, paced GET to a hosted service, the answer written to a file.
//   node --import tsx scripts/hosted-get.ts <label> <url> <out file>
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { hostedRequest, requestsMade } from './hosted.js';

const [label, url, out] = process.argv.slice(2);
if (label === undefined || url === undefined || out === undefined)
  throw new Error('give a label, a url and an output file');
const answer = await hostedRequest(label, url, { headers: { accept: 'application/json' } });
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, answer.text);
console.log(
  `status ${answer.status}, ${answer.text.length} bytes, written to ${out}; hosted requests so far: ${requestsMade()}`,
);
