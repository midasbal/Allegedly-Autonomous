// Prints the SHAPE of an account file: its keys, and a value only when it is a number or a base58 account address. Anything
// else (which could be key material) is shown as its length. Nothing secret is printed.
//
//   tsx scripts/peek-accounts.ts <file>...
import { readFileSync } from 'node:fs';

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
const show = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (typeof value === 'string') return ADDRESS.test(value) ? value : `<string of ${value.length}>`;
  if (Array.isArray(value))
    return depth > 3 ? `<array of ${value.length}>` : value.map((v) => show(v, depth + 1));
  if (typeof value === 'object')
    return depth > 3
      ? '<object>'
      : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, show(v, depth + 1)]));
  return `<${typeof value}>`;
};
for (const file of process.argv.slice(2)) {
  console.log(file);
  console.log(JSON.stringify(show(JSON.parse(readFileSync(file, 'utf8'))), null, 2));
}
