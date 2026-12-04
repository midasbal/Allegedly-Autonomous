import { describe, expect, it } from 'vitest';
import { hexToBytes } from '../src/bytes.js';
import { CARD_LIMITS } from '../src/card.js';
import { ERC8004_IDENTITY_REGISTRIES, LINK_NOTICE, checkLink, type LinkReport } from '../src/link.js';
import { throwawayAccount } from './support/ccd-tx.js';
import {
  BREAKERS,
  CARD_URL,
  PINNED_HASH,
  REGISTRY,
  TOKEN,
  NS,
  bytesOf,
  build,
  cardOf,
  cisEntry,
  compressedOf,
  ercEntry,
  facilitator,
  key,
  network,
  other,
  owner,
  run,
} from './support/link-world.js';

// The link check over a CONSTRUCTED Concordium chain and a CONSTRUCTED ERC-8004 registry (support/link-world.ts). The recorded live
// link is replayed in link-live.test.ts.
const result = (report: LinkReport, name: string) =>
  report.checks.filter((c) => c.name.endsWith(name) || c.name === name);
const failing = (report: LinkReport): string[] =>
  report.checks.filter((c) => c.result === 'fail').map((c) => c.name);

describe('the two-way link, passing', () => {
  it('passes when the same key is the wallet of the ERC-8004 agent and is bound in CIS-8 to the owner, and each card names the other', async () => {
    const { report } = await run();
    expect(failing(report)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.cis).toMatchObject({
      status: 'Active',
      owner: owner.address,
      key: { namespace: NS, address: key.address },
    });
    expect(report.erc).toEqual([
      {
        chainId: '84532',
        registry: REGISTRY,
        agentId: '7',
        owner: facilitator.address,
        tokenUri: CARD_URL,
        wallet: key.address,
      },
    ]);
    expect(report.evm).toEqual({ chainId: '84532', block: { number: '4242', hash: PINNED_HASH } });
    for (const name of [
      'cis.agent_active',
      'cis.key_bound',
      'cis.card_pinned',
      'link.cis_to_erc',
      'wallet_is_key',
      'link.erc_to_cis',
    ])
      expect(
        result(report, name).every((c) => c.result === 'pass'),
        name,
      ).toBe(true);
    expect(report.notice).toBe(LINK_NOTICE);
  });

  it('says the ERC-8004 owner proves nothing, as a warning, and shows who it is', async () => {
    const { report } = await run();
    const owned = report.checks.find((c) => c.name.endsWith('.owner'))!;
    expect(owned.result).toBe('warn');
    expect(owned.detail).toContain(facilitator.address);
    expect(owned.detail).toContain('proves nothing');
    expect(LINK_NOTICE).toContain('nothing about who owns the ERC-8004 agent token');
  });

  it('reads every EVM call at the one pinned block, naming it by its hash', async () => {
    const { evmCalls } = await run();
    expect(evmCalls.length).toBe(3);
    expect(new Set(evmCalls.map((c) => c.split('@')[1]))).toEqual(new Set([PINNED_HASH]));
  });

  it('accepts a tokenURI that is a data URI holding the card', async () => {
    const doc = bytesOf(cardOf([cisEntry, ercEntry()]));
    const uri = `data:application/json;base64,${Buffer.from(doc).toString('base64')}`;
    const { report, fetched } = await run({ erc: { owner: facilitator.address, uri, wallet: key.address } });
    expect(report.ok).toBe(true);
    expect(fetched).toEqual([CARD_URL]);
  });

  it('warns, and still passes, when the tokenURI is another URL than the agent_uri: that side is not pinned', async () => {
    const doc = bytesOf(cardOf([cisEntry, ercEntry()]));
    const { report } = await run({
      erc: { owner: facilitator.address, uri: 'https://elsewhere.example/c.json', wallet: key.address },
      documents: { 'https://elsewhere.example/c.json': doc },
    });
    expect(report.ok).toBe(true);
    expect(result(report, 'link.erc_side_unpinned')[0]!.result).toBe('warn');
  });
});

describe('the two-way link, failing', () => {
  it('fails when the ERC-8004 wallet is another key than the one bound in CIS-8', async () => {
    const { report } = await run({
      erc: { owner: facilitator.address, uri: CARD_URL, wallet: other.address },
    });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual([expect.stringContaining('wallet_is_key')]);
  });

  it('fails when the ERC-8004 agent has no wallet set', async () => {
    const zero = '0x0000000000000000000000000000000000000000';
    const { report } = await run({ erc: { owner: facilitator.address, uri: CARD_URL, wallet: zero } });
    expect(report.ok).toBe(false);
    expect(result(report, 'wallet_is_key')[0]!.detail).toContain('no wallet');
  });

  it('compares the wallet as an address, not as text: a lower case wallet still passes', async () => {
    const { report } = await run({
      erc: { owner: facilitator.address, uri: CARD_URL, wallet: key.address.toLowerCase() as `0x${string}` },
    });
    expect(report.ok).toBe(true);
  });

  it('fails when the document at the ERC-8004 tokenURI does not name the CIS-8004 agent', async () => {
    const doc = bytesOf(cardOf([ercEntry()]));
    const { report } = await run({
      erc: { owner: facilitator.address, uri: 'https://elsewhere.example/c.json', wallet: key.address },
      documents: { 'https://elsewhere.example/c.json': doc },
    });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual(['link.erc_to_cis']);
  });

  it('fails when the document at the tokenURI names another CIS-8004 token', async () => {
    const wrong = { agentId: 1644, agentRegistry: cisEntry.agentRegistry };
    const doc = bytesOf(cardOf([wrong, ercEntry()]));
    const { report } = await run({
      erc: { owner: facilitator.address, uri: 'https://elsewhere.example/c.json', wallet: key.address },
      documents: { 'https://elsewhere.example/c.json': doc },
    });
    expect(failing(report)).toEqual(['link.erc_to_cis']);
  });

  it('fails when the tokenURI is neither https nor a JSON data URI', async () => {
    for (const uri of [
      'ipfs://bafkreiffkwgvqplnbg6rev43eizpa3ldybfzb35koecyro67c6ezj5fsba',
      'http://card.example/a.json',
      '',
    ]) {
      const { report } = await run({ erc: { owner: facilitator.address, uri, wallet: key.address } });
      expect(report.ok, uri).toBe(false);
      expect(failing(report)).toEqual(['link.erc_to_cis']);
    }
  });

  it('fails when the pinned CIS-8004 card does not list an ERC-8004 agent, and makes no EVM call', async () => {
    const { report, evmCalls } = await run({ cisCard: [cisEntry] });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual(['link.cis_to_erc']);
    expect(evmCalls).toEqual([]);
  });

  it('does not follow a registration in a registry it does not trust, and makes no EVM call', async () => {
    const stranger = '0x00000000000000000000000000000000000000aa';
    const { report, evmCalls } = await run({ cisCard: [cisEntry, ercEntry(7, stranger)] });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual(['link.cis_to_erc']);
    expect(evmCalls).toEqual([]);
  });

  it('fails when the node is on another EVM chain than the registration names', async () => {
    const { report, evmCalls } = await run({ evmChainId: 1 });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual([expect.stringContaining('.chain')]);
    expect(evmCalls).toEqual([]);
  });

  it('fails when the registry has no such agent', async () => {
    const { report } = await run({ erc: null });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual([expect.stringContaining('.agent')]);
  });

  it('fails when the key is bound to someone else than the owner of the CIS-8004 agent', async () => {
    const { report } = await run({ agent: { keyOwner: throwawayAccount().address } });
    expect(report.ok).toBe(false);
    expect(failing(report)).toContain('cis.key_bound');
  });

  it('fails when the node names another owner for the agent (agentOf) than the owner the key and the by-key lookup agree on', async () => {
    // decideV2 compares the key's owner with the owner of the agent found BY THE KEY. The link check reads the agent again by its
    // token (agentOf) and compares that owner with the key's too: an inconsistent or lying node, which answers the two reads
    // differently, is caught only here. The chain is otherwise the good one.
    const b = build();
    const stranger = throwawayAccount().address;
    const reader = {
      ...b.reader,
      decodeReturn: async (a: Parameters<typeof b.reader.decodeReturn>[0]) => {
        const decoded = (await b.reader.decodeReturn(a)) as { Some?: Record<string, unknown>[] };
        if (a.entrypoint !== 'agentOf' || decoded.Some === undefined) return decoded;
        const copy = structuredClone(decoded) as { Some: Record<string, unknown>[] };
        copy.Some[0]!['owner_account'] = stranger;
        return copy;
      },
    };
    const report = await checkLink({
      reader,
      network,
      evm: b.evm,
      token: TOKEN,
      fetchCard: b.fetchCard,
      nowUnix: 1_796_300_000,
    });
    expect(report.ok).toBe(false);
    expect(report.cis.owner).toBe(stranger);
    expect(failing(report)).toContain('cis.key_bound');
    expect(result(report, 'cis.key_bound')[0]!.detail).toContain(
      'does not resolve to this agent for its owner',
    );
  });

  it('fails when the CIS-8004 agent stands behind no key', async () => {
    const { report, evmCalls } = await run({ agent: { external: false } });
    expect(report.ok).toBe(false);
    expect(result(report, 'cis.key_bound')[0]!.result).toBe('fail');
    // the wallet cannot match a key that is not there
    expect(failing(report).some((name) => name.endsWith('wallet_is_key'))).toBe(true);
    expect(evmCalls.length).toBeGreaterThan(0);
  });

  it('fails when the CIS-8004 agent is revoked', async () => {
    const { report } = await run({ agent: { status: 'Revoked' } });
    expect(report.ok).toBe(false);
    expect(failing(report)).toContain('cis.agent_active');
  });

  it('fails when the card served is not the card whose hash the owner pinned, and does not follow what that card says', async () => {
    // the served card lists the ERC-8004 agent and would link; it is not the card the owner pinned
    const { report, evmCalls } = await run({ pinnedCardBytes: bytesOf({ other: 'card' }) });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual(['cis.card_pinned', 'link.cis_to_erc']);
    expect(result(report, 'link.cis_to_erc')[0]!.detail).toContain('registrations are not followed');
    expect(result(report, 'cis.card_names_itself')).toEqual([]);
    expect(evmCalls).toEqual([]);
    expect(report.erc).toEqual([]);
  });

  it('uses the pinned bytes when the tokenURI is the agent_uri, and does not fetch the card a second time (a host that answers differently the second time gains nothing)', async () => {
    // the first request gets the pinned card; any later one would get a document that names no ERC-8004 agent and no CIS-8004 agent
    const lying = bytesOf(cardOf([]));
    const { report, fetched } = await run({ secondFetchBytes: lying });
    expect(fetched.filter((u) => u === CARD_URL)).toHaveLength(1);
    expect(report.ok).toBe(true);
    expect(result(report, 'link.erc_to_cis')[0]!.detail).toContain('read from the pinned bytes');
  });

  it('fails when the pinned bytes do not name the CIS-8004 agent, even if a later request would show a document that does', async () => {
    // the pinned card lists an ERC-8004 agent but not the CIS-8004 agent; a second fetch would return a card that lists both
    const pinnedWithoutSelf = [ercEntry()];
    const { report } = await run({
      cisCard: pinnedWithoutSelf,
      secondFetchBytes: bytesOf(cardOf([cisEntry, ercEntry()])),
    });
    expect(report.ok).toBe(false);
    expect(failing(report)).toEqual(['link.erc_to_cis']);
  });

  it('fails a binding conflict the gate would refuse: the same key held by another owner under the other accepted namespace', async () => {
    const rival = throwawayAccount().address;
    const { report } = await run({ agent: { conflictOwner: rival } });
    expect(report.ok).toBe(false);
    expect(failing(report)).toContain('cis.key_bound');
    expect(result(report, 'cis.key_bound')[0]!.detail).toContain('binding_conflict');
  });

  it('refuses a key that is not a secp256k1 key of the type its registration names, whatever its length', async () => {
    const thirtyThree = new Uint8Array(33).fill(2);
    const sixtyFive = new Uint8Array(65).fill(4);
    const cases: [string, { keyType: string; keyBytes: Uint8Array }][] = [
      ['ed25519 of 33 bytes', { keyType: 'ed25519', keyBytes: thirtyThree }],
      ['ed25519 of 32 bytes', { keyType: 'ed25519', keyBytes: new Uint8Array(32).fill(7) }],
      ['a compressed type with 65 bytes', { keyType: 'secp256k1-compressed', keyBytes: sixtyFive }],
      ['an uncompressed type with 33 bytes', { keyType: 'secp256k1-uncompressed', keyBytes: thirtyThree }],
      [
        'an uncompressed type without the 04 prefix',
        { keyType: 'secp256k1-uncompressed', keyBytes: new Uint8Array(65).fill(5) },
      ],
      ['an unknown type', { keyType: 'secp256r1-compressed', keyBytes: thirtyThree }],
      // the bytes ARE a valid compressed secp256k1 key bound in CIS-8, under a type that says they are something else
      [
        'an ed25519 type over the bytes of a real compressed secp256k1 key',
        { keyType: 'ed25519', keyBytes: hexToBytes(compressedOf(key)) },
      ],
      [
        'an uncompressed type over the bytes of a real compressed secp256k1 key',
        { keyType: 'secp256k1-uncompressed', keyBytes: hexToBytes(compressedOf(key)) },
      ],
      [
        'an uncompressed key that is not on the curve',
        { keyType: 'secp256k1-uncompressed', keyBytes: sixtyFive },
      ],
    ];
    for (const [name, agent] of cases) {
      const { report } = await run({ agent });
      expect(report.ok, name).toBe(false);
      expect(failing(report), name).toContain('cis.key_bound');
      expect(result(report, 'cis.key_bound')[0]!.detail, name).toContain('not a valid secp256k1 key');
      expect(report.cis.key, name).toBeNull();
    }
  });

  it('holds a data URI to the byte cap of a fetched card', async () => {
    const big = Buffer.alloc(CARD_LIMITS.maxBytes + 1, 0x20);
    const small = bytesOf(cardOf([cisEntry, ercEntry()]));
    const uri = (bytes: Uint8Array) =>
      `data:application/json;base64,${Buffer.from(bytes).toString('base64')}`;
    const tooBig = await run({ erc: { owner: facilitator.address, uri: uri(big), wallet: key.address } });
    expect(tooBig.report.ok).toBe(false);
    expect(failing(tooBig.report)).toEqual(['link.erc_to_cis']);
    expect(result(tooBig.report, 'link.erc_to_cis')[0]!.detail).toContain('larger than');
    // the same document inside the cap passes, so it is the size that was refused
    const fine = await run({ erc: { owner: facilitator.address, uri: uri(small), wallet: key.address } });
    expect(fine.report.ok).toBe(true);
    // a body longer than any card could be is refused before it is decoded
    const huge = await run({
      erc: {
        owner: facilitator.address,
        uri: `data:application/json;base64,${'A'.repeat(CARD_LIMITS.maxBytes * 2)}`,
        wallet: key.address,
      },
    });
    expect(failing(huge.report)).toEqual(['link.erc_to_cis']);
  });

  it('holds a fetched document at another URL to the same byte cap', async () => {
    const other = 'https://elsewhere.example/big.json';
    const { report } = await run({
      erc: { owner: facilitator.address, uri: other, wallet: key.address },
      documents: { [other]: new Uint8Array(CARD_LIMITS.maxBytes + 1) },
    });
    expect(failing(report)).toEqual(['link.erc_to_cis']);
  });

  it('fails for an agent that does not exist, without reading the EVM chain', async () => {
    const b = build();
    const report = await checkLink({
      reader: b.reader,
      network,
      evm: b.evm,
      token: '0100000000000000',
      fetchCard: b.fetchCard,
    });
    expect(report.ok).toBe(false);
    expect(report.checks[0]!.name).toBe('cis.agent');
    expect(b.evmCalls).toEqual([]);
  });

  it('only the registry in the trusted table is followed', () => {
    expect(Object.keys(ERC8004_IDENTITY_REGISTRIES)).toEqual(['84532']);
    expect(TOKEN).toBe('6b06000000000000');
  });
});

describe('the link check never passes by accident', () => {
  it('every single change to the setup that breaks a side makes the link fail', async () => {
    for (const [name, setup] of BREAKERS) {
      const { report } = await run(setup);
      expect(report.ok, name).toBe(false);
    }
    expect((await run()).report.ok).toBe(true);
  });
});
