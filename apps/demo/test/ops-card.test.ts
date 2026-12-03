import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BADGE_EXTENSION_URI,
  TESTNET_REGISTRY,
  badgeCaip19,
  badgeShort,
  sha256Hex,
  type CardFetcher,
} from '@allegedly-autonomous/core';
import { createCardFetcher } from '@allegedly-autonomous/core/node';
import { createOps } from '../src/ops.js';

// ops card set refuses, before anything is sent, unless the card file is usable, names this token in its badge extension, and
// is served at the URL byte for byte. With no seed configured, a flow that passes every check stops at the send step with its
// own message, which is how these tests tell "passed every check" from "refused".
const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const TOKEN = '6b06000000000000';
const SHORT = badgeShort(TESTNET_REGISTRY, TOKEN);
const URI = 'https://gist.githubusercontent.com/someone/abc/raw/rev/card.json';
const card = (tokenAddress: string): Uint8Array =>
  new TextEncoder().encode(
    `${JSON.stringify({ name: 'Demo', capabilities: { extensions: [{ uri: BADGE_EXTENSION_URI, params: { tokenAddress } }] } }, null, 2)}\n`,
  );

let dir: string;
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'allegedly-ops-card-'))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (name: string, bytes: Uint8Array | string): string => {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
};
const serving =
  (bytes: Uint8Array): CardFetcher =>
  (url) =>
    Promise.resolve({ ok: true, bytes, finalUrl: url, redirects: 0 });
const ops = createOps({ ownerAccount: '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR' });
const NO_SEED = 'sending a transaction needs the seed file and the owner account';

describe('ops card set refuses before it sends', () => {
  it('passes every check for a card that names the token and is served byte for byte (and then stops at the send step here)', async () => {
    const bytes = card(badgeCaip19(GENESIS, SHORT));
    const p = file('good.json', bytes);
    await expect(
      ops.setCard({ uri: URI, file: p, tokenId: TOKEN, fetchCard: serving(bytes) }),
    ).rejects.toThrow(NO_SEED);
  });

  it('refuses when the served bytes differ from the file by even one byte', async () => {
    const bytes = card(badgeCaip19(GENESIS, SHORT));
    const p = file('a.json', bytes);
    const other = Uint8Array.from(bytes);
    other[other.length - 1] = 0x20; // the trailing newline replaced by a space
    await expect(
      ops.setCard({ uri: URI, file: p, tokenId: TOKEN, fetchCard: serving(other) }),
    ).rejects.toThrow(/hash to .* not to the file's .*Nothing was sent/);
    await expect(
      ops.setCard({ uri: URI, file: p, tokenId: TOKEN, fetchCard: serving(bytes.slice(0, -1)) }),
    ).rejects.toThrow('Nothing was sent');
  });

  it('refuses when the card cannot be fetched, naming the reason', async () => {
    const p = file('b.json', card(SHORT));
    const refused: CardFetcher = () =>
      Promise.resolve({
        ok: false,
        error: 'blocked_address',
        detail: 'the host resolves to an address that is not public',
      });
    await expect(ops.setCard({ uri: URI, file: p, tokenId: TOKEN, fetchCard: refused })).rejects.toThrow(
      /blocked_address.*Nothing was sent/,
    );
  });

  it('refuses a card whose badge names another token, no badge at all, or a token address that is not one', async () => {
    const other = card(badgeShort(TESTNET_REGISTRY, '0100000000000000'));
    await expect(
      ops.setCard({ uri: URI, file: file('c.json', other), tokenId: TOKEN, fetchCard: serving(other) }),
    ).rejects.toThrow('does not name this token');
    const none = new TextEncoder().encode('{"name":"x"}');
    await expect(
      ops.setCard({ uri: URI, file: file('d.json', none), tokenId: TOKEN, fetchCard: serving(none) }),
    ).rejects.toThrow('does not name this token');
    const junk = card('not-a-token!');
    await expect(
      ops.setCard({ uri: URI, file: file('e.json', junk), tokenId: TOKEN, fetchCard: serving(junk) }),
    ).rejects.toThrow('does not name this token');
  });

  it('refuses a card file that is not a JSON object, one that is too large, and one that is not a file', async () => {
    await expect(
      ops.setCard({
        uri: URI,
        file: file('f.json', 'not json'),
        tokenId: TOKEN,
        fetchCard: serving(new Uint8Array()),
      }),
    ).rejects.toThrow('not usable');
    await expect(
      ops.setCard({
        uri: URI,
        file: file('g.json', '[1,2]'),
        tokenId: TOKEN,
        fetchCard: serving(new Uint8Array()),
      }),
    ).rejects.toThrow('not usable');
    await expect(
      ops.setCard({
        uri: URI,
        file: file('h.json', new Uint8Array(300 * 1024 + 1).fill(0x20)),
        tokenId: TOKEN,
        fetchCard: serving(new Uint8Array()),
      }),
    ).rejects.toThrow('at most');
    await expect(
      ops.setCard({ uri: URI, file: dir, tokenId: TOKEN, fetchCard: serving(new Uint8Array()) }),
    ).rejects.toThrow();
  });

  it('refuses an agent_uri over 4096 bytes before it reads anything', async () => {
    await expect(
      ops.setCard({
        uri: `https://example.org/${'a'.repeat(4100)}`,
        file: file('i.json', card(SHORT)),
        tokenId: TOKEN,
      }),
    ).rejects.toThrow('4096');
  });

  it('with the real guard, refuses a URL that is not https or points inside, and no connection is attempted', async () => {
    const bytes = card(SHORT);
    const p = file('j.json', bytes);
    // the real card fetcher, with the resolver and the connector injected: nothing is resolved and no socket is opened, so a
    // guard that stops working makes `attempts` non-empty and fails the test, and no packet leaves
    const attempts: string[] = [];
    const guarded = createCardFetcher({
      resolve: () => Promise.reject(new Error('no resolver in this test')),
      transport: (req) => {
        attempts.push(req.address);
        return Promise.reject(new Error('no connector in this test'));
      },
    });
    await expect(
      ops.setCard({ uri: 'http://example.org/card.json', file: p, tokenId: TOKEN, fetchCard: guarded }),
    ).rejects.toThrow(/not_https/);
    await expect(
      ops.setCard({ uri: 'https://127.0.0.1/card.json', file: p, tokenId: TOKEN, fetchCard: guarded }),
    ).rejects.toThrow(/blocked_address/);
    await expect(
      ops.setCard({
        uri: 'https://169.254.169.254/latest/meta-data',
        file: p,
        tokenId: TOKEN,
        fetchCard: guarded,
      }),
    ).rejects.toThrow(/blocked_address/);
    expect(attempts).toEqual([]);
  });

  it('computes the hash from the file bytes, the same as sha256 of those bytes', async () => {
    const bytes = card(SHORT);
    // the error that reports a mismatch names the file's hash, so the hash it computed is visible
    const p = file('k.json', bytes);
    await expect(
      ops.setCard({ uri: URI, file: p, tokenId: TOKEN, fetchCard: serving(new TextEncoder().encode('{}')) }),
    ).rejects.toThrow(sha256Hex(bytes));
  });
});
