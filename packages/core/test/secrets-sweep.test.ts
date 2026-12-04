// F8: the secrets sweep takes its roots and secrets directory as arguments, recognises each secret file by kind, searches only for the
// PRIVATE fields of that kind, prints counts, kinds and attribution (never a value or a part of one), and exits non-zero on a finding.
// Everything here uses made-up secrets in a temporary directory. This test never touches the real secrets directory, and the sweep is
// not run against it by the assistant (the owner runs it; see the README).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = resolve(fileURLToPath(new URL('../../../scripts/secrets-sweep.mjs', import.meta.url)));

interface Hit {
  file: string;
  secret: string;
  rule: string;
  encoding: string;
}
interface Sweep {
  secretFiles: number;
  needles: number;
  filesScanned: number;
  unreadable: number;
  summary: { file: string; kind: string; needles: number; publicAddresses: number }[];
  hits: Hit[];
  filesWithHits: string[];
  excluded: { dir: string; exists: boolean; files: number }[];
}
const mod = (await import(pathToFileURL(script).href)) as {
  sweep(args: { secretsDir: string; roots: string[]; excludes?: string[] }): Sweep;
  classify(text: string): {
    kind: string;
    needles: { value: string; rule: string }[];
    publicAddresses: number;
  };
  isPublicAddress(value: string): boolean;
};

// made-up values, all of them: none is a real key, phrase, token or identity
// (derived from a hash chain, so that no value is a piece of another: a periodic filler would make every value a substring of the rest)
const hex = (n: number, seed: number): string => {
  let out = '';
  for (let block = 0; out.length < n; block++)
    out += createHash('sha256').update(`fake-sweep-value-${seed}-${block}`).digest('hex');
  return out.slice(0, n);
};
const PHRASE = 'harbor velvet candle meadow quartz lantern copper willow ember falcon glacier ribbon';
const EVM_KEY = `0x${hex(64, 1)}`;
const CCD_KEY = hex(64, 2);
const TOKEN = 'tok_fakeBearer0123456789ABCDEF';
const SIGN_KEY = hex(64, 3);
const VERIFY_KEY = hex(64, 4);
const ENC_SECRET = hex(64, 5);
const ENC_PUBLIC = hex(192, 6);
const ADDRESS = '3ZfakeAddressFakeAddressFakeAddressFakeAddress123';
const CRED_ID = hex(96, 7);
const IDENTITY_SIGNATURE = hex(320, 8);
const ID_CRED_PUB = hex(96, 9);
const PROOFS = hex(400, 10);
const FIRST_NAME = 'Fakefirstname-Longer-Than-Sixteen';
const ACCOUNT_SECRET = hex(64, 11);
const NOTE_LINE = 'a free note with a made up secret line that no kind describes';
const NOTE_HEX = hex(40, 12);
// valid addresses (Base58Check with the account version byte, and an EVM address), and look-alikes that are not
const VALID_ACCOUNT = '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C';
const VALID_ACCOUNT_2 = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const BAD_CHECKSUM_ACCOUNT = `${VALID_ACCOUNT.slice(0, -1)}${VALID_ACCOUNT.endsWith('z') ? 'y' : 'z'}`;
const EVM_ADDRESS = `0x${hex(40, 14)}`;
const FAUCET_SHORT = 'faucet-token-22-chars'.padEnd(22, 'x'); // 22 characters, like the faucet0 of the owner's file
const FAUCET_LONG = hex(64, 15);

const wallet = (extra: Record<string, unknown> = {}) => ({
  type: 'fake-wallet-export',
  v: 1,
  environment: 'testnet',
  value: {
    accountKeys: {
      keys: { '0': { keys: { '0': { signKey: SIGN_KEY, verifyKey: VERIFY_KEY } }, threshold: 1 } },
      threshold: 1,
    },
    address: ADDRESS,
    credentials: { '0': CRED_ID },
    ...extra,
  },
});

function world(): {
  secrets: string;
  root: string;
  other: string;
  put: (rel: string, content: string) => string;
} {
  const base = mkdtempSync(resolve(tmpdir(), 'sweep-test-'));
  const secrets = resolve(base, 'secrets');
  const root = resolve(base, 'repo');
  const other = resolve(base, 'evidence');
  for (const dir of [secrets, root, other, resolve(root, 'node_modules')])
    mkdirSync(dir, { recursive: true });
  const put = (rel: string, content: string): string => {
    const path = resolve(secrets, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  put('seed.txt', `${PHRASE}\n`);
  put('evm.key', `${EVM_KEY}\n`);
  put('keys/ccd.key', `${CCD_KEY}\n`);
  put('token.txt', `${TOKEN}\n`);
  put('wallet.json', JSON.stringify(wallet()));
  put(
    'genesis.json',
    JSON.stringify({ ...wallet().value, encryptionSecretKey: ENC_SECRET, encryptionPublicKey: ENC_PUBLIC }),
  );
  put(
    'identities/identity.json',
    JSON.stringify({
      v: 0,
      value: {
        preIdentityObject: { idCredPub: ID_CRED_PUB, proofsOfKnowledge: PROOFS },
        attributeList: {
          validTo: '202912',
          createdAt: '202612',
          maxAccounts: 238,
          chosenAttributes: { firstName: FIRST_NAME, nationality: 'DE' },
        },
        signature: IDENTITY_SIGNATURE,
      },
    }),
  );
  put(
    'identities/accounts.json',
    JSON.stringify({
      A: { address: ADDRESS, credId: CRED_ID, cred: 1, identityIndex: 0 },
      B: { address: `${ADDRESS}B`, credId: hex(96, 13), cred: 2, identityIndex: 1, extra: ACCOUNT_SECRET },
    }),
  );
  put('notes.txt', `${NOTE_LINE}\nsecond line, short\nkey material ${NOTE_HEX} follows\n`);
  return { secrets, root, other, put };
}

/** Writes `content` as a file in the root and returns the hits the sweep reports on that file. */
function hitsFor(w: ReturnType<typeof world>, content: string, name = 'subject.txt'): Hit[] {
  const path = resolve(w.root, name);
  writeFileSync(path, content);
  return mod.sweep({ secretsDir: w.secrets, roots: [w.root] }).hits.filter((h) => h.file === path);
}
const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

describe('what each kind of secret file is, and which of its fields are needles', () => {
  const w = world();
  const summary = new Map(
    mod.sweep({ secretsDir: w.secrets, roots: [w.root] }).summary.map((s) => [s.file, s]),
  );

  it('recognises every kind, and reports it by its path relative to the secrets directory', () => {
    const kinds = Object.fromEntries([...summary].map(([file, s]) => [file.split('\\').join('/'), s.kind]));
    expect(kinds).toEqual({
      'seed.txt': 'seed',
      'evm.key': 'evm-key',
      'keys/ccd.key': 'ccd-key',
      'token.txt': 'token',
      'wallet.json': 'wallet-export',
      'genesis.json': 'wallet-export',
      'identities/identity.json': 'identity',
      'identities/accounts.json': 'accounts',
      'notes.txt': 'unclassified',
    });
  });

  it('takes the private fields as needles, with the path of each, and no public field', () => {
    const rules = (text: string) => mod.classify(text).needles.map((n) => `${n.rule}`);
    expect(rules(JSON.stringify(wallet()))).toEqual(['$.value.accountKeys.keys.0.keys.0.signKey']);
    expect(rules(JSON.stringify(wallet().value))).toEqual(['$.accountKeys.keys.0.keys.0.signKey']);
    expect(
      rules(
        JSON.stringify({
          ...wallet().value,
          encryptionSecretKey: ENC_SECRET,
          encryptionPublicKey: ENC_PUBLIC,
        }),
      ),
    ).toEqual(['$.accountKeys.keys.0.keys.0.signKey', '$.encryptionSecretKey']);
    const identity = JSON.stringify({
      preIdentityObject: { idCredPub: ID_CRED_PUB },
      attributeList: { validTo: '202912', chosenAttributes: { firstName: FIRST_NAME, nationality: 'DE' } },
      signature: IDENTITY_SIGNATURE,
    });
    expect(rules(identity)).toEqual(['$.signature', '$.attributeList.chosenAttributes.firstName']);
    expect(rules(`${PHRASE}\n`)).toEqual(['seed phrase', 'BIP-39 seed derived from the phrase']);
    expect(rules(`${EVM_KEY}\n`)).toEqual(['whole file']);
    expect(
      rules(
        JSON.stringify({
          A: { address: ADDRESS, credId: CRED_ID, cred: 1, identityIndex: 0, k: ACCOUNT_SECRET },
        }),
      ),
    ).toEqual(['$.A.k']);
  });

  it('counts the needles of each file (summary), and the unclassified file is the only one on the broad rules', () => {
    expect(summary.get('seed.txt')!.needles).toBe(2);
    expect(summary.get('evm.key')!.needles).toBe(1);
    expect(summary.get('wallet.json')!.needles).toBe(1);
    expect(summary.get('genesis.json')!.needles).toBe(2);
    expect(summary.get('identities/accounts.json')!.needles).toBe(1);
    expect(summary.get('notes.txt')!.needles).toBeGreaterThan(2);
  });
});

describe('public fields next to private ones are not needles', () => {
  it.each([
    ['a verify key (wallet export)', VERIFY_KEY],
    ['an account address', ADDRESS],
    ['a credential id', CRED_ID],
    ['an encryption public key', ENC_PUBLIC],
    ['the identity commitments (idCredPub)', ID_CRED_PUB],
    ['the identity proofs of knowledge', PROOFS],
    ['a short attribute (a country code)', 'DE'],
    ['the validity dates of an identity', '202912'],
  ])('%s appears in a root file and is not a hit', (_name, value) => {
    const w = world();
    expect(hitsFor(w, `public: ${value}\n`)).toEqual([]);
    expect(run(['--secrets', w.secrets, '--root', w.root]).status).toBe(0);
  });

  it('the address of the second account of the index, which sits beside a private field, is public too', () => {
    const w = world();
    expect(hitsFor(w, `${ADDRESS}B and ${hex(96, 13)}`)).toEqual([]);
  });
});

describe('private fields are found, in every encoding, with the file and the field named', () => {
  const asBase64Bytes = (h: string) => Buffer.from(h, 'hex').toString('base64');
  const asBase64Text = (t: string) => Buffer.from(t, 'utf8').toString('base64');

  it.each([
    ['a sign key (wallet export)', SIGN_KEY, 'wallet.json', '$.value.accountKeys.keys.0.keys.0.signKey'],
    ['the same sign key in the bare export', SIGN_KEY, 'genesis.json', '$.accountKeys.keys.0.keys.0.signKey'],
    ['an encryption secret key', ENC_SECRET, 'genesis.json', '$.encryptionSecretKey'],
    ['the identity signature', IDENTITY_SIGNATURE, 'identities/identity.json', '$.value.signature'],
    [
      'a chosen attribute of the identity',
      FIRST_NAME,
      'identities/identity.json',
      '$.value.attributeList.chosenAttributes.firstName',
    ],
    ['a private field of the account index', ACCOUNT_SECRET, 'identities/accounts.json', '$.B.extra'],
    ['an EVM key', EVM_KEY, 'evm.key', 'whole file'],
    ['an Ed25519 key', CCD_KEY, 'keys/ccd.key', 'whole file'],
    ['a token', TOKEN, 'token.txt', 'whole file'],
  ])('%s', (_name, value, secret, rule) => {
    const w = world();
    const forms: [string, string][] = [['as written', value]];
    if (/^(0x)?[0-9a-f]+$/i.test(value)) {
      const bare = value.replace(/^0x/, '');
      forms.push(
        ['upper case', bare.toUpperCase()],
        ['lower case with 0x', `0x${bare.toLowerCase()}`],
        ['upper case with 0x', `0x${bare.toUpperCase()}`],
      );
      if (bare.length % 2 === 0) forms.push(['base64 of the bytes', asBase64Bytes(bare)]);
    }
    forms.push(['base64 of the text', asBase64Text(value)]);
    for (const [encoding, text] of forms) {
      const hits = hitsFor(w, `leaked: ${text}\n`, `leak-${encoding.replace(/\W/g, '')}.log`);
      expect(
        hits.map((h) => ({ secret: h.secret.split('\\').join('/'), rule: h.rule })),
        encoding,
      ).toContainEqual({ secret, rule });
      // the label names how it was found; a form that is the value itself (an EVM key already has 0x and lower case) is "as written"
      const expected = text === value ? 'as written' : encoding;
      expect(
        hits.some(
          (h) => h.secret.split('\\').join('/') === secret && h.rule === rule && h.encoding === expected,
        ),
        `${encoding} -> ${expected}`,
      ).toBe(true);
    }
  });

  it('a seed phrase is found as written, wrapped over lines, and as the BIP-39 seed derived from it', () => {
    const w = world();
    const plain = hitsFor(w, `phrase: ${PHRASE}\n`, 'a.txt');
    expect(plain.map((h) => h.rule)).toContain('seed phrase');
    const wrapped = hitsFor(
      w,
      `phrase:\n${PHRASE.split(' ').slice(0, 6).join(' ')}\n${PHRASE.split(' ').slice(6).join('\n')}\n`,
      'b.txt',
    );
    expect(wrapped.map((h) => h.rule)).toContain('seed phrase');
    const derived = mod.classify(`${PHRASE}\n`).needles.find((n) => n.rule.startsWith('BIP-39'))!.value;
    expect(derived).toMatch(/^[0-9a-f]{128}$/);
    const seedHits = hitsFor(w, `seed ${derived}\n`, 'c.txt');
    expect(seedHits.map((h) => h.rule)).toContain('BIP-39 seed derived from the phrase');
  });

  it('an unclassified file falls back to the broad rules: a line and a hex run are found, and it is reported as unclassified', () => {
    const w = world();
    const hits = hitsFor(w, `${NOTE_LINE}\n`, 'n1.txt');
    expect(hits.map((h) => h.secret)).toContain('notes.txt');
    expect(hitsFor(w, `x ${NOTE_HEX} y`, 'n2.txt').map((h) => h.rule)).toContain('hex run');
    const r = run(['--secrets', w.secrets, '--root', w.root]);
    expect(r.stdout).toMatch(/notes\.txt {2}kind=unclassified/);
    expect(r.stdout).toContain('unclassified: the broad rules were used');
  });
});

describe('an address is public wherever it sits', () => {
  it('is decided by decoding (Base58Check), not by shape: a look-alike with a bad checksum is not public', () => {
    expect(mod.isPublicAddress(VALID_ACCOUNT)).toBe(true);
    expect(mod.isPublicAddress(VALID_ACCOUNT_2)).toBe(true);
    expect(mod.isPublicAddress(EVM_ADDRESS)).toBe(true);
    expect(VALID_ACCOUNT).toHaveLength(50);
    expect(BAD_CHECKSUM_ACCOUNT).toHaveLength(50);
    expect(mod.isPublicAddress(BAD_CHECKSUM_ACCOUNT)).toBe(false);
    expect(mod.isPublicAddress(`0x${hex(41, 16)}`)).toBe(false);
    expect(mod.isPublicAddress(`0x${hex(64, 17)}`)).toBe(false); // an EVM key is not an address
    expect(mod.isPublicAddress(FAUCET_SHORT)).toBe(false);
  });

  it('in an unclassified text file: an address beside a private value is dropped and counted, the private value stays', () => {
    const text = `${VALID_ACCOUNT}\n${EVM_ADDRESS}\n${NOTE_LINE}\n${BAD_CHECKSUM_ACCOUNT}\n`;
    const c = mod.classify(text);
    expect(c.kind).toBe('unclassified');
    expect(c.publicAddresses).toBe(2);
    const values = c.needles.map((n) => n.value);
    expect(values).toContain(NOTE_LINE);
    expect(values).toContain(BAD_CHECKSUM_ACCOUNT); // a look-alike is not known to be public
    expect(values).not.toContain(VALID_ACCOUNT);
    expect(values).not.toContain(EVM_ADDRESS);
  });

  it('in an unclassified JSON file: its address leaves are dropped, and its pretty-printed lines are not needles', () => {
    const text = JSON.stringify({ list: [VALID_ACCOUNT, FAUCET_LONG], other: { who: EVM_ADDRESS } }, null, 2);
    const c = mod.classify(text);
    expect(c.kind).toBe('unclassified');
    expect(c.publicAddresses).toBe(2);
    expect(c.needles.map((n) => [n.value, n.rule])).toContainEqual([FAUCET_LONG, '$.list.1']);
    for (const n of c.needles) expect(n.value, n.rule).not.toContain(VALID_ACCOUNT);
  });

  it('in every other kind too: an address among the needles of a recognised kind is dropped', () => {
    const wallet = JSON.stringify({
      accountKeys: {
        keys: { '0': { keys: { '0': { signKey: SIGN_KEY, verifyKey: VERIFY_KEY } }, threshold: 1 } },
        threshold: 1,
      },
      encryptionSecretKey: VALID_ACCOUNT, // a field named secret that holds an address: still public
    });
    const c = mod.classify(wallet);
    expect(c.kind).toBe('wallet-export');
    expect(c.needles.map((n) => n.value)).toEqual([SIGN_KEY]);
    expect(c.publicAddresses).toBe(1);
  });

  it('a root file that holds only a public address is not a hit, and one holding the private value beside it is', () => {
    const w = world();
    w.put('misc.txt', `${VALID_ACCOUNT}\n${NOTE_LINE}\n`);
    expect(hitsFor(w, `address ${VALID_ACCOUNT} and ${EVM_ADDRESS}\n`, 'addr.txt')).toEqual([]);
    const hits = hitsFor(w, `${VALID_ACCOUNT} ${NOTE_LINE}\n`, 'both.txt');
    expect(hits.map((h) => h.secret)).toContain('misc.txt');
  });

  it('the summary says how many public addresses each secret file dropped', () => {
    const w = world();
    w.put('misc.txt', `${VALID_ACCOUNT}\n${EVM_ADDRESS}\n${NOTE_LINE}\n`);
    const r = run(['--secrets', w.secrets, '--root', w.root]);
    expect(r.stdout).toMatch(/misc\.txt {2}kind=unclassified {2}needles=\d+ {2}public-addresses-dropped=2/);
    expect(r.stdout).toMatch(/seed\.txt {2}kind=seed {2}needles=2 {2}public-addresses-dropped=0/);
  });
});

describe('the address-map kind: a JSON object of strings with at least one valid account address', () => {
  const map = { '0': VALID_ACCOUNT, '1': VALID_ACCOUNT_2, faucet0: FAUCET_SHORT, faucet1: FAUCET_LONG };

  it('takes every string of 16 or more characters that is not an address, with its path, and drops the addresses', () => {
    const c = mod.classify(JSON.stringify(map));
    expect(c.kind).toBe('address-map');
    expect(c.needles.map((n) => [n.value, n.rule])).toEqual([
      [FAUCET_SHORT, '$.faucet0'],
      [FAUCET_LONG, '$.faucet1'],
    ]);
    expect(c.publicAddresses).toBe(2);
  });

  it('is not chosen without an address, or when a value is not a string', () => {
    expect(mod.classify(JSON.stringify({ a: FAUCET_SHORT, b: FAUCET_LONG })).kind).toBe('unclassified');
    expect(mod.classify(JSON.stringify({ '0': VALID_ACCOUNT, faucet0: FAUCET_SHORT, n: 4 })).kind).toBe(
      'unclassified',
    );
    expect(mod.classify(JSON.stringify({ '0': BAD_CHECKSUM_ACCOUNT, faucet0: FAUCET_SHORT })).kind).toBe(
      'unclassified',
    );
  });

  it('finds the private strings in a root file, by field path, and finds no address', () => {
    const w = world();
    w.put('faucet-accounts.json', JSON.stringify(map, null, 2));
    expect(hitsFor(w, `${VALID_ACCOUNT} ${VALID_ACCOUNT_2}\n`, 'public.txt')).toEqual([]);
    const short = hitsFor(w, `seen ${FAUCET_SHORT}\n`, 'short.txt');
    expect(short.map((h) => [h.secret, h.rule])).toContainEqual(['faucet-accounts.json', '$.faucet0']);
    const long = hitsFor(w, `${FAUCET_LONG.toUpperCase()}\n`, 'long.txt');
    expect(long.map((h) => [h.secret, h.rule, h.encoding])).toContainEqual([
      'faucet-accounts.json',
      '$.faucet1',
      'upper case',
    ]);
    const kinds = new Map(
      mod.sweep({ secretsDir: w.secrets, roots: [w.root] }).summary.map((s) => [s.file, s]),
    );
    expect(kinds.get('faucet-accounts.json')).toMatchObject({
      kind: 'address-map',
      needles: 2,
      publicAddresses: 2,
    });
  });
});

describe('--exclude', () => {
  it('skips the files under a directory, prints the exclusion first and counts the files it skipped', () => {
    const w = world();
    const wallet = resolve(w.root, 'wallet-storage');
    mkdirSync(wallet, { recursive: true });
    writeFileSync(resolve(wallet, 'storage.json'), JSON.stringify({ signature: SIGN_KEY }));
    writeFileSync(resolve(wallet, 'second.json'), `note ${SIGN_KEY}`);
    // without the exclusion the needle in it is found
    const without = run(['--secrets', w.secrets, '--root', w.root]);
    expect(without.status).toBe(1);
    expect(without.stdout.split('\n')[0]).toBe('excluded directories: none');
    // with it, it is not scanned, not reported, and the exclusion is the first thing printed
    const withExclude = run(['--secrets', w.secrets, '--root', w.root, '--exclude', wallet]);
    expect(withExclude.status).toBe(0);
    expect(withExclude.stdout.split('\n')[0]).toBe(`EXCLUDED (not scanned): ${wallet}  (2 file(s) skipped)`);
    expect(withExclude.stdout).not.toContain('HIT');
    expect(withExclude.stdout).not.toContain('storage.json');
    expect(withExclude.stdout).toMatch(/files scanned: \d+/);
  });

  it('is repeatable, names a directory that does not exist, and does not hide a leak anywhere else', () => {
    const w = world();
    const one = resolve(w.root, 'one');
    const two = resolve(w.root, 'two');
    mkdirSync(one);
    mkdirSync(two);
    writeFileSync(resolve(one, 'a.log'), SIGN_KEY);
    writeFileSync(resolve(two, 'b.log'), SIGN_KEY);
    const missing = resolve(w.root, 'missing');
    const both = run([
      '--secrets',
      w.secrets,
      '--root',
      w.root,
      '--exclude',
      one,
      '--exclude',
      two,
      '--exclude',
      missing,
    ]);
    expect(both.status).toBe(0);
    const top = both.stdout.split('\n').slice(0, 3);
    expect(top).toEqual([
      `EXCLUDED (not scanned): ${one}  (1 file(s) skipped)`,
      `EXCLUDED (not scanned): ${two}  (1 file(s) skipped)`,
      `EXCLUDED (not scanned): ${missing}  (directory not found)`,
    ]);
    // a leak in a directory that is not excluded is still found
    writeFileSync(resolve(w.root, 'elsewhere.log'), SIGN_KEY);
    const still = run(['--secrets', w.secrets, '--root', w.root, '--exclude', one, '--exclude', two]);
    expect(still.status).toBe(1);
    expect(still.stdout).toContain(`HIT ${resolve(w.root, 'elsewhere.log')}`);
    expect(still.stdout).not.toContain(resolve(one, 'a.log'));
  });

  it('wrong arguments: --exclude needs a value', () => {
    const w = world();
    expect(run(['--secrets', w.secrets, '--root', w.root, '--exclude']).status).toBe(2);
    expect(run(['--secrets', w.secrets, '--root', w.root, '--exclude', '--root', w.root]).status).toBe(2);
  });
});

describe('output and exit codes', () => {
  const everyValue = [
    PHRASE,
    EVM_KEY,
    CCD_KEY,
    TOKEN,
    SIGN_KEY,
    VERIFY_KEY,
    ENC_SECRET,
    ENC_PUBLIC,
    CRED_ID,
    IDENTITY_SIGNATURE,
    ID_CRED_PUB,
    PROOFS,
    FIRST_NAME,
    ACCOUNT_SECRET,
    NOTE_LINE,
    NOTE_HEX,
    ADDRESS,
  ];

  it('exits 0 and prints counts, the kind and needle count of each secret file, and nothing else', () => {
    const w = world();
    const r = run(['--secrets', w.secrets, '--root', w.root, '--root', w.other]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('RESULT: clean');
    expect(r.stdout).toMatch(/secret files read: 9 /);
    expect(r.stdout).toMatch(/seed.txt {2}kind=seed {2}needles=2/);
    expect(r.stdout).toMatch(/files holding a private value: 0/);
    for (const value of everyValue) expect(r.stdout + r.stderr).not.toContain(value);
  });

  it('exits 1 with the root file, the secret file, the rule and the encoding, and no value or part of one', () => {
    const w = world();
    const leak = resolve(w.other, 'leak.log');
    writeFileSync(leak, `key=${SIGN_KEY.toUpperCase()}\nphrase ${PHRASE}\n`);
    const r = run(['--secrets', w.secrets, '--root', w.root, '--root', w.other]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('RESULT: FOUND');
    expect(r.stdout).toContain(
      `HIT ${leak}  secret=wallet.json  rule=$.value.accountKeys.keys.0.keys.0.signKey  encoding=upper case`,
    );
    expect(r.stdout).toContain(`HIT ${leak}  secret=seed.txt  rule=seed phrase  encoding=as written`);
    expect(r.stdout).toMatch(/files holding a private value: 1/);
    for (const value of everyValue) expect(r.stdout + r.stderr, value.slice(0, 12)).not.toContain(value);
    // no part of a value either: no run of 8 characters of any value is printed
    for (const value of everyValue.filter((v) => v.length >= 24))
      for (let i = 0; i + 8 <= value.length; i += 4)
        expect(r.stdout, `part of a value at ${i}`).not.toContain(value.slice(i, i + 8));
  });

  it('does not count a hit in node_modules, and does not scan the secrets directory itself when it lies under a root', () => {
    const w = world();
    writeFileSync(resolve(w.root, 'node_modules', 'x.js'), SIGN_KEY);
    expect(run(['--secrets', w.secrets, '--root', w.root]).status).toBe(0);
    expect(run(['--secrets', w.secrets, '--root', resolve(w.secrets, '..')]).status).toBe(0);
  });

  it('exits 3 when the secrets directory holds nothing to look for (empty, missing, or only public fields), and 2 on wrong arguments', () => {
    const w = world();
    const empty = resolve(w.secrets, '..', 'empty');
    mkdirSync(empty);
    expect(run(['--secrets', empty, '--root', w.root]).status).toBe(3);
    expect(run(['--secrets', resolve(w.secrets, '..', 'missing'), '--root', w.root]).status).toBe(3);
    const publicOnly = resolve(w.secrets, '..', 'public-only');
    mkdirSync(publicOnly);
    writeFileSync(
      resolve(publicOnly, 'accounts.json'),
      JSON.stringify({ A: { address: ADDRESS, credId: CRED_ID, cred: 1, identityIndex: 0 } }),
    );
    expect(run(['--secrets', publicOnly, '--root', w.root]).status).toBe(3);
    for (const args of [
      [],
      ['--secrets', w.secrets],
      ['--root', w.root],
      ['--secrets'],
      ['--secrets', w.secrets, '--root'],
      ['--bogus', 'x'],
    ])
      expect(run(args).status, args.join(' ')).toBe(2);
  });

  it('takes its roots from the arguments: a root that is not named is not scanned', () => {
    const w = world();
    writeFileSync(resolve(w.other, 'leak.log'), SIGN_KEY);
    expect(run(['--secrets', w.secrets, '--root', w.root]).status).toBe(0);
    expect(run(['--secrets', w.secrets, '--root', w.other]).status).toBe(1);
  });

  it('the library call returns counts, the summary and the hits, and no value', () => {
    const w = world();
    writeFileSync(resolve(w.root, 'leak.ts'), `const k = '${CCD_KEY}';`);
    const result = mod.sweep({ secretsDir: w.secrets, roots: [w.root] });
    expect(Object.keys(result).sort()).toEqual([
      'excluded',
      'filesScanned',
      'filesWithHits',
      'hits',
      'needles',
      'secretFiles',
      'summary',
      'unreadable',
    ]);
    expect(result.hits.map((h) => h.secret.split('\\').join('/'))).toContain('keys/ccd.key');
    for (const value of everyValue) expect(JSON.stringify(result)).not.toContain(value);
  });
});
