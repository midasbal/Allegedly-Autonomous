// Generates spec/vectors/receipt-v2.vectors.json (receipt v2, a draft).
//
// Provenance of each vector is stated in the file:
//   recorded: the body is what the resolver produced from reads recorded on the live Concordium testnet (the
//             throwaway key K of Stage 0 probe P1), unchanged apart from the recorder address.
//   derived:  the body is a recorded one in which some reads were replaced (an empty record is `00`, an owner is
//             swapped in the recorded bytes) and the decoded section, matched namespace and verdict were recomputed
//             with the decision function. Their return bytes were not decoded by a node.
//
// Usage: AA_VECTOR_KEY_FILE=<path to a throwaway key file> pnpm --filter @allegedly-autonomous/core exec tsx scripts/generate-spec-vectors-v2.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import { bytesToHex } from '../src/bytes.js';
import { canonicalBytes, canonicalHash, canonicalJson } from '../src/canonical-json.js';
import { decideV2, type NamespaceView } from '../src/decide-v2.js';
import { RECORDER_MESSAGE_PREFIX_V2, recorderMessage } from '../src/receipt.js';
import { resolveV2 } from '../src/resolver-v2.js';
import type { ReceiptBodyV2 } from '../src/types-v2.js';
import { loadNamespaceCase } from '../test/support/fixtures.js';
import { RecordedChainReader } from '../test/support/recorded-reader.js';

const keyFile = process.env['AA_VECTOR_KEY_FILE'];
if (!keyFile) throw new Error('set AA_VECTOR_KEY_FILE to the path of a throwaway recorder key file');
const recorder = privateKeyToAccount(readFileSync(keyFile, 'utf8').trim() as `0x${string}`);

const fixture = loadNamespaceCase('k-binding-conflict');
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const CAIP2 = 'eip155:84532';
const LEGACY = 'eip155';

async function resolved(acceptNamespaces: string[]): Promise<ReceiptBodyV2> {
  const { body } = await resolveV2({
    paymentPayload: fixture.paymentPayload,
    requirements: fixture.requirements,
    policy: { ...fixture.policy, acceptNamespaces },
    reader: new RecordedChainReader(fixture.calls),
    nowUnix: fixture.nowUnix,
  });
  return body;
}

const readOf = (body: ReceiptBodyV2, id: string, namespace: string) => {
  const found = body.reads.find((r) => r.id === id && r.namespace === namespace);
  if (found === undefined) throw new Error(`no ${id} read for ${namespace}`);
  return found;
};

/** The 32 owner bytes of an ownerOfKey return: after the Some tag (01). */
const OWNER_OFFSET = 1;
const OWNER_LENGTH = 32;
const swapOwner = (returnHex: string, ownerFrom: string): string =>
  `${returnHex.slice(0, OWNER_OFFSET * 2)}${ownerFrom.slice(OWNER_OFFSET * 2, (OWNER_OFFSET + OWNER_LENGTH) * 2)}${returnHex.slice((OWNER_OFFSET + OWNER_LENGTH) * 2)}`;

/** Rebuilds the decoded section, matched namespace and verdict of `body` from its matches, as the gate would. */
function recompute(body: ReceiptBodyV2): ReceiptBodyV2 {
  const views: NamespaceView[] = body.decoded!.matches.map((m) => ({
    namespace: m.namespace,
    key: m.keyOwner === null ? null : { owner: m.keyOwner, status: m.keyStatus! },
    agent:
      m.tokenId === null
        ? null
        : {
            tokenId: m.tokenId,
            owner: m.agentOwner!,
            status: m.agentStatus!,
            agentWallet: m.agentOwner!,
            hasExternalReference: true,
            revocationReason: null,
            revokedAt: null,
            agentUri: null,
            metadataHash: null,
          },
  }));
  const decision = decideV2({ views, policy: {} });
  const out = clone(body);
  out.decoded = decision.decoded;
  out.verdict = decision.verdict;
  out.pin = decision.pin;
  out.binding.matched = decision.decoded.selected?.namespace ?? null;
  return out;
}

const withMatch = (
  body: ReceiptBodyV2,
  namespace: string,
  change: Partial<
    ReceiptBodyV2['decoded'] extends infer D ? (D extends { matches: (infer M)[] } ? M : never) : never
  >,
): ReceiptBodyV2 => {
  const out = clone(body);
  const match = out.decoded!.matches.find((m) => m.namespace === namespace)!;
  Object.assign(match, change);
  return out;
};

const empty = (
  body: ReceiptBodyV2,
  namespace: string,
  id: 'ownerOfKey' | 'agentByExternalReference',
): void => {
  readOf(body, id, namespace).returnHex = '00';
};
const setOwner = (body: ReceiptBodyV2, namespace: string, from: string): void => {
  const target = readOf(body, 'ownerOfKey', namespace);
  target.returnHex = swapOwner(target.returnHex, readOf(body, 'ownerOfKey', from).returnHex);
};

// A: recorded. The throwaway key K is bound by two different accounts, under two namespaces, each with an agent.
const conflict = await resolved([CAIP2, LEGACY]);
// B: recorded. The same key read under the one namespace of the payment chain only.
const acceptCaip2Only = await resolved([CAIP2]);
// C: derived. Both namespaces are read and only the CAIP-2 one holds records.
const acceptBoth = clone(conflict);
for (const id of ['ownerOfKey', 'agentByExternalReference'] as const) empty(acceptBoth, LEGACY, id);
const acceptBothBody = recompute(
  withMatch(
    withMatch(acceptBoth, LEGACY, {
      keyOwner: null,
      keyStatus: null,
      agentOwner: null,
      agentStatus: null,
      tokenId: null,
    }),
    CAIP2,
    {},
  ),
);
// D: derived, the demo migration after step 1. The key is Active in both namespaces under one owner, and the agent
// is linked to the legacy key only.
const migration = clone(conflict);
const legacyOwner = conflict.decoded!.matches.find((m) => m.namespace === LEGACY)!.keyOwner!;
setOwner(migration, CAIP2, LEGACY);
empty(migration, CAIP2, 'agentByExternalReference');
const migrationBody = recompute(
  withMatch(
    withMatch(migration, CAIP2, {
      keyOwner: legacyOwner,
      agentOwner: null,
      agentStatus: null,
      tokenId: null,
    }),
    LEGACY,
    {},
  ),
);
// E: derived, the same body with a read id that this version does not replay.
const unknownRead = clone(acceptCaip2Only);
unknownRead.reads.push({
  ...clone(unknownRead.reads[0]!),
  id: 'getMetadata',
  entrypoint: 'getMetadata',
  parameterHex: '00',
  returnHex: '00',
});
delete (unknownRead.reads[unknownRead.reads.length - 1] as { namespace?: string }).namespace;

// Only the vector that carries the recorder signature names a recorder, as in the v1 vectors.
conflict.recorder = { address: recorder.address };

type Provenance = 'recorded' | 'derived';
const bodies: [string, Provenance, string, ReceiptBodyV2][] = [
  [
    'refuse-binding-conflict-from-recorded-reads',
    'recorded',
    'Key K is Active under two different owners, one in eip155:84532 and one in eip155. The reads are the recorded ones of Stage 0 probe P1, at one pinned block.',
    conflict,
  ],
  [
    'accept-matched-caip2-recorded',
    'recorded',
    'The same key read under eip155:84532 only: accepted, matched eip155:84532.',
    acceptCaip2Only,
  ],
  [
    'accept-matched-caip2-both-namespaces-read',
    'derived',
    'Both namespaces are read and only eip155:84532 holds records: accepted, matched eip155:84532, the legacy namespace recorded as empty.',
    acceptBothBody,
  ],
  [
    'accept-migration-key-in-both-agent-in-one',
    'derived',
    'One owner holds the key Active in both namespaces and the agent is linked to the legacy key only: accepted, matched eip155, no conflict.',
    migrationBody,
  ],
  [
    'accept-with-unknown-read-id-replays-as-skip',
    'derived',
    'A recorded accept with one more read whose id (getMetadata) a verifier of this version does not replay. A replay reports that read as skip and every other check passes.',
    unknownRead,
  ],
];

const vectors = bodies.map(([name, provenance, note, body]) => ({
  name,
  provenance,
  note,
  body,
  canonicalJson: canonicalJson(body),
  canonicalUtf8Hex: bytesToHex(canonicalBytes(body)),
  id: canonicalHash(body),
}));

// One body checked under both rule sets. A v1 body is valid as v1 and invalid as v2, and a v2 body the other way round:
// the version tag selects the rules, and a body is never judged by the other version's.
const v1Doc = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../spec/vectors/receipt-v1.vectors.json'),
    'utf8',
  ),
) as { vectors: { name: string; body: unknown; id: string }[] };
const v1Vector = v1Doc.vectors.find((v) => v.name === 'accept-with-chain-reads')!;
const dispatch = [
  {
    name: 'a-v1-body',
    body: v1Vector.body,
    id: v1Vector.id,
    validAs: { '1': true, '2': false },
  },
  {
    name: 'a-v2-body',
    body: acceptCaip2Only,
    id: canonicalHash(acceptCaip2Only),
    validAs: { '1': false, '2': true },
  },
];

const signed = vectors.find((v) => v.name === 'refuse-binding-conflict-from-recorded-reads')!;
const message = recorderMessage(signed.id, '2');
const signature = await recorder.signMessage({ message });

const out = {
  description:
    'Test vectors for receipt v2 (a draft). For each vector, canonicalJson is the RFC 8785 canonical form of body, canonicalUtf8Hex is its UTF-8 encoding, and id is the lowercase hex SHA-256 of those bytes. provenance says whether the reads were recorded on the live testnet or derived from recorded ones. Recorder, owner and payer values are public testnet values.',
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
    `  ${v.name}: ${(v.body.verdict as { decision: string; reason: string }).reason}, matched ${String(v.body.binding.matched)}`,
  );
