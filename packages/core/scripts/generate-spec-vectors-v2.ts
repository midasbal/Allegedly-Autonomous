// Generates spec/vectors/receipt-v2.vectors.json (receipt v2).
//
// Every vector is "recorded": its body is what the resolver produced from reads made on the live Concordium testnet, at
// the finalized block named in the vector, unchanged. Where the body was made by this script rather than carried from
// the recording (the module vectors), the script ran the resolver over the recorded reads of the named fixture with the
// trusted module set or the module policy changed, and the vector's note says so. No read is invented, no return byte
// is edited and no verdict is computed by hand.
//
// The fixtures are in packages/core/test/fixtures/namespaces, written by scripts/record-namespaces.ts.
//
// Usage: AA_VECTOR_KEY_FILE=<path to a throwaway key file> pnpm --filter @allegedly-autonomous/core exec tsx scripts/generate-spec-vectors-v2.ts
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import { bytesToHex } from '../src/bytes.js';
import { canonicalBytes, canonicalHash, canonicalJson } from '../src/canonical-json.js';
import { NETWORK_CONFIGS, type TrustedModules } from '../src/networks.js';
import { RECORDER_MESSAGE_PREFIX_V2, recorderMessage } from '../src/receipt.js';
import { resolveV2 } from '../src/resolver-v2.js';
import type { ReceiptBodyV2 } from '../src/types-v2.js';
import { loadNamespaceCase, type NamespaceCase } from '../test/support/fixtures.js';
import { RecordedChainReader } from '../test/support/recorded-reader.js';

const keyFile = process.env['AA_VECTOR_KEY_FILE'];
if (!keyFile) throw new Error('set AA_VECTOR_KEY_FILE to the path of a throwaway recorder key file');
const recorder = privateKeyToAccount(readFileSync(keyFile, 'utf8').trim() as `0x${string}`);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const CAIP2 = 'eip155:84532';

/** Runs the resolver over the recorded reads of a fixture, with the policy or the trusted set changed. */
async function resolved(
  fixture: NamespaceCase,
  change: {
    acceptNamespaces?: string[];
    modules?: 'refuse' | 'record';
    trustedModules?: TrustedModules;
  } = {},
): Promise<ReceiptBodyV2> {
  const { body } = await resolveV2({
    paymentPayload: fixture.paymentPayload,
    requirements: fixture.requirements,
    policy: {
      ...fixture.policy,
      ...(change.acceptNamespaces ? { acceptNamespaces: change.acceptNamespaces } : {}),
      ...(change.modules ? { modules: change.modules } : {}),
    },
    reader: new RecordedChainReader(fixture.calls),
    nowUnix: fixture.nowUnix,
    ...(change.trustedModules ? { trustedModules: change.trustedModules } : {}),
  });
  return body;
}

/** The body the live resolution made, carried unchanged. */
function carried(fixture: NamespaceCase): ReceiptBodyV2 {
  if (fixture.body === undefined) throw new Error(`${fixture.name} holds no body: record it again`);
  return clone(fixture.body);
}

const conflict = load('k-binding-conflict');
const step1 = load('payer-migration-step1');
const now = load('payer-migrated-now');
const failover = load('payer-failover');
const crosscheck = load('payer-crosscheck');
function load(name: string): NamespaceCase {
  return loadNamespaceCase(name);
}

const trusted = NETWORK_CONFIGS.testnet.trustedModules;
const withoutAgentModule: TrustedModules = { keyRegistry: trusted.keyRegistry, agentRegistry: [] };

// the one signed vector names the throwaway recorder
const conflictBody = await resolved(conflict);
conflictBody.recorder = { address: recorder.address };

// a recorded accept with one more real read, of an entrypoint a verifier of this version does not replay
const extra = now.extraReads?.[0];
if (extra === undefined) throw new Error('payer-migrated-now holds no extra read: record it again');
const withExtraRead = carried(now);
// The recorded extra read is a real getAgentWallet call. That id became replayable with the native rail, so the vector labels
// the same real bytes with the reserved id operatorOf, which this verifier does not replay (the note says so).
withExtraRead.reads.push({
  ...(clone(extra) as unknown as ReceiptBodyV2['reads'][number]),
  id: 'operatorOf',
});

type Entry = {
  name: string;
  fixture: { name: string };
  note: string;
  body: ReceiptBodyV2;
  /** The signature the gate's recorder made over the id, for a receipt that was signed when it was made. */
  recorderSignature?: string;
  /** What sits beside the receipt and outside its id: the presentation an attestation was checked on. */
  attachments?: unknown;
};
function liveFilesOf(stage: string): string[] {
  const liveDir = resolve(dirname(fileURLToPath(import.meta.url)), '../test/fixtures', stage);
  if (!existsSync(liveDir)) return [];
  return readdirSync(liveDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => resolve(liveDir, f));
}
const entries: Entry[] = [
  {
    name: 'refuse-binding-conflict-from-recorded-reads',
    fixture: conflict,
    note: 'Key K is Active under two different owners, one in eip155:84532 and one in eip155. The reads are the recorded ones of the first investigation, at one pinned block.',
    body: conflictBody,
  },
  {
    name: 'accept-matched-caip2-recorded',
    fixture: conflict,
    note: 'The same key K read under eip155:84532 only: accepted, matched eip155:84532. The accepted list was narrowed by policy; the reads are the recorded ones.',
    body: await resolved(conflict, { acceptNamespaces: [CAIP2] }),
  },
  {
    name: 'accept-matched-caip2-both-namespaces-read',
    fixture: now,
    note: 'The demo payer key after migration step 3, both namespaces read: eip155:84532 is Active with the agent, the bare eip155 key is Revoked. Accepted, matched eip155:84532.',
    body: carried(now),
  },
  {
    name: 'accept-migration-key-in-both-agent-in-one',
    fixture: step1,
    note: 'The demo payer key at a block between migration step 1 (cf4b370a) and step 2 (3778346b): one owner holds the key Active in both namespaces and the agent is linked to the bare key only. Accepted, matched eip155, no conflict.',
    body: carried(step1),
  },
  {
    name: 'accept-with-unknown-read-id-replays-as-skip',
    fixture: now,
    note: 'The recorded accept above with one more read at the same block: the bytes of a real getAgentWallet call of the selected agent, labelled with the reserved id operatorOf (getAgentWallet itself is replayed since the native rail). The id is registered but reserved, so a verifier of this version does not replay it: it reports that read as skip and every other check passes.',
    body: withExtraRead,
  },
  {
    name: 'refuse-module-untrusted',
    fixture: now,
    note: 'The same recorded block, resolved with a trusted set that lacks the CIS-8004 module (policy.modules refuse, the default). Nothing is read from either registry: the refusal names the registry and its module reference.',
    body: await resolved(now, { trustedModules: withoutAgentModule }),
  },
  {
    name: 'accept-module-untrusted-flagged-by-record-policy',
    fixture: now,
    note: 'The same trusted set with policy.modules record: the resolution is accepted and the CIS-8004 module is flagged in chain.untrustedModules.',
    body: await resolved(now, { trustedModules: withoutAgentModule, modules: 'record' }),
  },
  {
    name: 'accept-after-failover-from-closed-port',
    fixture: failover,
    note: 'The demo payer key resolved with the primary endpoint a real closed port (127.0.0.1:1, connection refused) and the TLS testnet node second. chain.nodes records the failover node. Informational: a replay ignores it for the verdict.',
    body: carried(failover),
  },
  {
    name: 'accept-with-crosscheck-agreed',
    fixture: crosscheck,
    note: 'The demo payer key resolved with the cross-check on: the TLS testnet node pinned the block and the plaintext testnet node confirmed the same hash. chain.nodes records both and that they agreed.',
    body: carried(crosscheck),
  },
];

// The receipts the gate made during the live checks of the owner mandate, key rotation and attestation, carried unchanged from the
// fixtures scripts/record-live-receipts-v2.ts wrote. Each is a real receipt whose replay passed against the live testnet.
// The native-rail work adds the receipts of the native Concordium rail, recorded the same way (scripts/record-live-native.ts).
for (const stage of ['live-gate-receipts', 'live-native-rail'])
  for (const file of liveFilesOf(stage)) {
    const live = JSON.parse(readFileSync(file, 'utf8')) as {
      name: string;
      note: string;
      receipt: { body: ReceiptBodyV2; recorderSignature?: string; attachments?: unknown };
    };
    // a receipt refused before any chain read pins no block, which a vector must say: it stays a live fixture and a unit test
    if (live.receipt.body.chain === null) continue;
    entries.push({
      name: live.name,
      fixture: { name: `${stage}/${live.name}` },
      note: live.note,
      body: live.receipt.body,
      ...(live.receipt.recorderSignature !== undefined
        ? { recorderSignature: live.receipt.recorderSignature }
        : {}),
      ...(live.receipt.attachments !== undefined ? { attachments: live.receipt.attachments } : {}),
    });
  }

const vectors = entries.map(({ name, fixture, note, body, recorderSignature, attachments }) => {
  const block = body.chain?.block;
  if (block === undefined) throw new Error(`${name} has no pinned block`);
  return {
    name,
    provenance: 'recorded',
    block: { hash: block.hash, height: block.height },
    fixture: fixture.name,
    note,
    body,
    // the live receipts were signed by the gate's recorder when they were made: its signature over the id, which is public
    ...(recorderSignature !== undefined ? { recorderSignature } : {}),
    ...(attachments !== undefined ? { attachments } : {}),
    canonicalJson: canonicalJson(body),
    canonicalUtf8Hex: bytesToHex(canonicalBytes(body)),
    id: canonicalHash(body),
  };
});

// One body checked under both rule sets. A v1 body is valid as v1 and invalid as v2, and a v2 body the other way round:
// the version tag selects the rules, and a body is never judged by the other version's.
const v1Doc = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../spec/vectors/receipt-v1.vectors.json'),
    'utf8',
  ),
) as { vectors: { name: string; body: unknown; id: string }[] };
const v1Vector = v1Doc.vectors.find((v) => v.name === 'accept-with-chain-reads')!;
const v2Vector = vectors.find((v) => v.name === 'accept-matched-caip2-both-namespaces-read')!;
const dispatch = [
  { name: 'a-v1-body', body: v1Vector.body, id: v1Vector.id, validAs: { '1': true, '2': false } },
  { name: 'a-v2-body', body: v2Vector.body, id: v2Vector.id, validAs: { '1': false, '2': true } },
];

const signed = vectors.find((v) => v.name === 'refuse-binding-conflict-from-recorded-reads')!;
const message = recorderMessage(signed.id, '2');
const signature = await recorder.signMessage({ message });

const out = {
  description:
    'Test vectors for receipt v2. For each vector, canonicalJson is the RFC 8785 canonical form of body, canonicalUtf8Hex is its UTF-8 encoding, and id is the lowercase hex SHA-256 of those bytes. Every vector is recorded: its reads were made on the live Concordium testnet at the finalized block named in the vector (the module vectors run the resolver over those recorded reads with the trusted set or the module policy changed, as their notes say). Recorder, owner and payer values are public testnet values. chain.nodes is informational: it is in the hashed body but a replay does not use it for the verdict.',
  idAlgorithm: 'lowercase hex of SHA-256 over the RFC 8785 canonical UTF-8 bytes of body',
  recorderMessagePrefix: RECORDER_MESSAGE_PREFIX_V2,
  vectors,
  dispatch: {
    description:
      'The same receipt envelope checked under the rules of version 1 and of version 2. validAs gives the expected result for each version. A verifier reads v first and applies only that version.',
    cases: dispatch,
  },
  recorderVector: {
    vector: signed.name,
    message,
    scheme: 'EIP-191 personal_sign over the UTF-8 message',
    address: recorder.address,
    signature,
  },
};

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../../../spec/vectors/receipt-v2.vectors.json');
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, `${JSON.stringify(out, null, 2)}\n`);
console.log(`wrote ${target} with ${vectors.length} vectors and ${dispatch.length} dispatch cases`);
for (const v of vectors)
  console.log(
    `  ${v.name}: ${(v.body.verdict as { reason: string }).reason}, matched ${String(v.body.binding.matched)}, block ${v.block.height}`,
  );
