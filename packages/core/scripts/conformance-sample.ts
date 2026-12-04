// Builds the sample of keys the conformance run compares, from OUR OWN node scan (not from a hosted service) and, on testnet, from the
// public keys of the throwaway key files in AA_SAMPLE_KEY_DIR (key material is read to derive a public key and is never written or
// printed: the sample holds public keys only, labelled by an index). No hosted request is made here.
//   AA_SAMPLE_KEY_DIR=<dir of key files> node --import tsx scripts/conformance-sample.ts <mainnet|testnet> <scan.jsonl> <out.json>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';

const [networkArg, scanPath, out] = process.argv.slice(2);
if ((networkArg !== 'mainnet' && networkArg !== 'testnet') || scanPath === undefined || out === undefined)
  throw new Error('usage: <mainnet|testnet> <scan.jsonl> <out.json>');

export interface Sample {
  id: string;
  network: 'mainnet' | 'testnet';
  /** The key as the registry holds it, or as a binding registers it. */
  keyType: string;
  namespace: string;
  keyHex: string;
  /** Where the sample came from. */
  source: string;
  /** What it is a sample of. */
  category: string;
  /** The agent token the scan found behind the key, if any. */
  token: string | null;
}

interface ScanLine {
  n: number;
  token: string;
  found: boolean;
  status?: Record<string, unknown>;
  uri?: string | null;
  ext?: {
    kind?: { Cis8?: { key_type: string; namespace: string; public_key: (string | number)[] }[] };
  } | null;
}
const scan = readFileSync(scanPath, 'utf8')
  .split('\n')
  .filter((l) => l.trim() !== '')
  .map((l) => JSON.parse(l) as ScanLine)
  .filter((l) => l.found && l.ext?.kind?.Cis8?.[0] !== undefined);
const statusOf = (l: ScanLine): string => Object.keys(l.status ?? {})[0] ?? '?';
const asSample = (l: ScanLine, category: string): Sample => {
  const k = l.ext!.kind!.Cis8![0]!;
  return {
    id: `${networkArg}:token ${l.n}`,
    network: networkArg as 'mainnet' | 'testnet',
    keyType: k.key_type,
    namespace: k.namespace,
    keyHex: Buffer.from(k.public_key.map(Number)).toString('hex'),
    source: `scan, token ${l.n} (${statusOf(l)})`,
    category,
    token: l.token,
  };
};
const evm = (l: ScanLine): boolean =>
  /^secp256k1/.test(l.ext!.kind!.Cis8![0]!.key_type) && /^eip155(:|$)/.test(l.ext!.kind!.Cis8![0]!.namespace);
const stride = <T>(items: T[], count: number): T[] => {
  if (items.length <= count) return items;
  const step = items.length / count;
  return Array.from({ length: count }, (_, i) => items[Math.floor(i * step)]!);
};

const samples: Sample[] = [];
const seen = new Set<string>();
const add = (s: Sample | undefined): void => {
  if (s === undefined) return;
  const key = `${s.namespace}|${s.keyHex}`;
  if (seen.has(key)) return;
  seen.add(key);
  samples.push(s);
};

if (networkArg === 'mainnet') {
  const onChain1 = scan.filter(
    (l) => evm(l) && l.ext!.kind!.Cis8![0]!.namespace === 'eip155:1' && statusOf(l) === 'Active',
  );
  for (const l of onChain1
    .filter((x) => x.ext!.kind!.Cis8![0]!.key_type === 'secp256k1-compressed')
    .slice(0, 3))
    add(asSample(l, 'EVM key under eip155:1, registered compressed'));
  for (const l of stride(onChain1, 20)) add(asSample(l, 'EVM key under eip155:1'));
  for (const ns of ['eip155:50', 'eip155:42220'])
    for (const l of scan.filter((x) => evm(x) && x.ext!.kind!.Cis8![0]!.namespace === ns).slice(0, 2))
      add(asSample(l, `EVM key under ${ns}`));
  for (const l of scan.filter((x) => evm(x) && statusOf(x) !== 'Active').slice(0, 3))
    add(asSample(l, 'key of a revoked agent'));
  for (const prefix of ['solana:', 'cosmos:', 'near:', 'ccd:'])
    add(
      asSample(
        scan.find((x) => x.ext!.kind!.Cis8![0]!.namespace.startsWith(prefix))!,
        `key that is not an EVM key (${prefix}...)`,
      ),
    );
  // a key nobody registered: a fixed throwaway key
  const stranger = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
  add({
    id: 'mainnet:never registered',
    network: 'mainnet',
    keyType: 'secp256k1-uncompressed',
    namespace: 'eip155:1',
    keyHex: stranger.publicKey.slice(2),
    source: 'a fixed throwaway key',
    category: 'a key nobody registered',
    token: null,
  });
} else {
  for (const l of stride(
    scan.filter((x) => evm(x) && statusOf(x) === 'Active'),
    8,
  ))
    add(asSample(l, 'EVM key behind an Active agent'));
  for (const l of scan.filter((x) => evm(x) && statusOf(x) !== 'Active').slice(0, 3))
    add(asSample(l, 'key of a revoked agent'));
  for (const l of scan.filter((x) => !evm(x)).slice(0, 2)) add(asSample(l, 'key that is not an EVM key'));
  // the throwaway keys of the testnet checks (bound, revoked, transferred, unlinked and never-bound cases are among them): every
  // `.key` file directly in the directory named by AA_SAMPLE_KEY_DIR, and in its immediate subdirectories. Only the PUBLIC key
  // derived from each is used, and the sample is labelled by an index, not by the file's name.
  const files: string[] = [];
  const keyDir = process.env['AA_SAMPLE_KEY_DIR'];
  if (keyDir === undefined || keyDir === '') throw new Error('set AA_SAMPLE_KEY_DIR');
  for (const entry of readdirSync(keyDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.key')) files.push(resolve(keyDir, entry.name));
    if (entry.isDirectory())
      for (const f of readdirSync(resolve(keyDir, entry.name)))
        if (f.endsWith('.key')) files.push(resolve(keyDir, entry.name, f));
  }
  files.sort();
  let n = 0;
  for (const file of files) {
    const text = readFileSync(file, 'utf8').trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(text)) continue;
    const account = privateKeyToAccount(text as `0x${string}`);
    const name = `throwaway-${String(n + 1).padStart(2, '0')}`;
    for (const namespace of n < 20 ? ['eip155:84532'] : ['eip155:84532', 'eip155']) {
      add({
        id: `testnet:${name}@${namespace}`,
        network: 'testnet',
        keyType: 'secp256k1-uncompressed',
        namespace,
        keyHex: account.publicKey.slice(2),
        source: `the public key of a throwaway test key (${name})`,
        category: 'key of an earlier test run',
        token: null,
      });
    }
    n += 1;
    if (samples.length >= 40) break;
  }
}
writeFileSync(out, `${JSON.stringify(samples, null, 1)}\n`);
console.log(`${samples.length} samples written to ${out}`);
const counts = new Map<string, number>();
for (const s of samples) counts.set(s.category, (counts.get(s.category) ?? 0) + 1);
for (const [c, k] of counts) console.log(`  ${k}  ${c}`);
