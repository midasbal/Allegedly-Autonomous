// Operator tool for the Concordium side of the lifecycle. It never prints a key, a seed or a passcode.
//
// Every command acts under the namespace eip155:<chain id> unless it is told otherwise (the chain is the one in
// AA_PAYMENT_NETWORK, default eip155:84532). The bare legacy namespace eip155 is never a default: it has to be named
// and the flag --legacy-namespace has to be given with it.
//
//   ops status [--namespace <ns>]
//                  show who owns an EVM key in the registries and which agent stands behind it, under one namespace
//   ops set-reference --namespace <ns> (--token <hex> | --from <ns>)
//                  repoint the owner's Active agent at the key bound under <ns> (CIS-8004.setExternalReference). The
//                  agent is named by its token, or by the namespace it stands behind today. Refuses unless the key is
//                  Active under <ns> for the owner account.
//   ops revoke-key --namespace <ns> [--dry-run]
//                  revoke the key's binding under one namespace (CIS-8.revoke). It never touches an agent. --dry-run
//                  asks the node to run the update as the owner account and sends nothing.
//   ops bind [--namespace <ns>]
//                  bind the EVM key to the owner account in the CIS-8 key registry, signing with the key
//   ops register [--namespace <ns>]
//                  register a new agent that carries the key bound under <ns> as its external reference
//   ops revoke [--namespace <ns>]
//                  revoke the active agent that stands behind the key under <ns>
//   ops log-anchor --log <receipt-log.jsonl> --anchors <log-anchors.jsonl> [--dry-run]
//                  anchor the head of the seller's receipt log on Concordium: ONE register-data transaction from the seller's own
//                  account (AA_ANCHOR_ADDRESS, AA_ANCHOR_KEY_FILE), 81 bytes of the 256 allowed. The log is verified first. The
//                  anchor is appended to the anchors file once the transaction is finalized. --dry-run builds and signs the
//                  transaction, prints the data, and sends nothing.
//   ops submit-proof <proof.json>
//                  the owner's side of `allegedly bind sign`: checks the agent's signed proof and, if every check passes,
//                  sends it to the key registry from the owner account. Needs no key of the agent's.
//   ops mandate show [--token <hex>]
//                  read the owner mandate stored on the agent token now
//   ops mandate set (--value <text> | --exp <unix> [--max <n>] [--asset <0x>] [--payee <0x>]...) [--token <hex>] [--dry-run]
//                  write an owner mandate (key aa/mandate) on the agent token, from the owner account. The value must
//                  parse and name the owner account. The node is asked first, always.
//   ops mandate clear [--expired] [--token <hex>] [--dry-run]
//                  the agent registry has no entrypoint that removes a metadata entry, so this writes an EMPTY value, which
//                  the gate reads as no mandate. With --expired it writes an explicitly expired mandate instead.
//   ops card set --uri <https url> --file <card.json> [--token <hex>] [--dry-run]
//                  set the agent's card: agent_uri and metadata_hash in ONE transaction. The hash is the SHA-256 of the
//                  file. Nothing is sent unless the bytes the URL serves right now hash to the same value, and the card's
//                  badge extension names this token. The node is asked first, always.
//   ops attest show [--token <hex>]
//                  read the attestation anchor (key aa/attestation) stored on the agent token now
//   ops attest set --file <presentation.json> [--requirement-file <path>] [--token <hex>] [--dry-run]
//                  anchor an owner attestation: writes v=1;sha256=<hash of the presentation> at aa/attestation, from the
//                  owner account. Nothing is sent unless the file passes the gate's every check (allegedly attest check)
//                  for this token and this owner account. The node is asked first, always.
//   ops rotate --new-key-file <path> [--amount <atomic units>]
//                  rotate the agent from the key in AA_OPS_KEY_FILE to the new key, owner continuity kept: the new key signs
//                  a binding proof, the owner submits it, the agent is repointed at the new key, the old key's binding is
//                  revoked. Every step is a dry run on the node first, then sent; it stops at the first failure. After each
//                  step it prints the registry state of both keys and the gate's verdict for each (asked over a copy of the
//                  seller's pin book, so asking changes nothing). Needs AA_SELLER_PAY_TO and the pin book (AA_OPS_PIN_BOOK,
//                  or AA_DATA_DIR/pins.json).
//
// Flags: --legacy-namespace allows the bare eip155 for --namespace or --from, or selects it when no namespace is given.
//
// Environment (every value is a path or an address, never a key):
//   AA_OPS_KEY_FILE          file holding the EVM key to act on (0x-prefixed 32-byte hex); not needed by submit-proof
//   AA_CONCORDIUM_SEED_FILE  file holding the owner wallet's seed phrase (bind, register, revoke)
//   AA_OWNER_ACCOUNT         the owner's Concordium account address (base58)
//   AA_OWNER_CRED            the credential number of that account under the seed (default 0)
//   AA_OWNER_IDENTITY        the identity index of that account under the seed (default 0)
//   AA_PAYMENT_NETWORK       the payment chain as eip155:<chain id> (default eip155:84532)
//   AA_OPS_PUBLIC_KEY        the key's uncompressed public key (130 hex characters): register needs only this, not the key file
//   AA_OPS_SPONSOR_URL       an owner sponsor service (e.g. http://127.0.0.1:4024): every transaction is then sponsored, and the
//                            owner account pays nothing. The node is still asked first
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  LEGACY_NAMESPACE,
  REGISTER_DATA_MAX_BYTES,
  buildMandate,
  isNamespace,
  namespaceForChain,
  parseAttestationRequirement,
  verifyReceiptLog,
} from '@allegedly-autonomous/core';
import { readJsonLinesFile } from '@allegedly-autonomous/core/node';
import { NETWORK } from '../src/config.js';
import { gateVerdict } from '../src/gate-verdict.js';
import { readCcdKeyFile } from '../src/key-file.js';
import { anchorHead, createAnchorSender, lastAnchoredSeq } from '../src/log-anchor.js';
import { createOps } from '../src/ops.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    namespace: { type: 'string' },
    token: { type: 'string' },
    from: { type: 'string' },
    'dry-run': { type: 'boolean' },
    'legacy-namespace': { type: 'boolean' },
    value: { type: 'string' },
    exp: { type: 'string' },
    max: { type: 'string' },
    asset: { type: 'string' },
    payee: { type: 'string', multiple: true },
    expired: { type: 'boolean' },
    'new-key-file': { type: 'string' },
    amount: { type: 'string' },
    uri: { type: 'string' },
    file: { type: 'string' },
    'requirement-file': { type: 'string' },
    log: { type: 'string' },
    anchors: { type: 'string' },
  },
});
const command = positionals[0];
const legacy = values['legacy-namespace'] === true;

/** A namespace argument. The bare legacy one is accepted only with --legacy-namespace. */
const checked = (value: string | undefined, flag: string): string | undefined => {
  if (value === undefined) return undefined;
  if (!isNamespace(value)) throw new Error(`${flag} must be eip155:<chain id>`);
  if (value === LEGACY_NAMESPACE && !legacy)
    throw new Error(
      `${flag} eip155 is the legacy bare namespace: new work uses eip155:<chain id>. Add --legacy-namespace if you really mean it`,
    );
  return value;
};

const paymentNetwork = process.env['AA_PAYMENT_NETWORK'];
const configured =
  paymentNetwork === undefined || paymentNetwork === '' ? namespaceForChain('84532') : paymentNetwork;
if (!isNamespace(configured) || configured === LEGACY_NAMESPACE)
  throw new Error('AA_PAYMENT_NETWORK must be eip155:<chain id>');

const explicit = checked(values.namespace, '--namespace');
if (explicit === undefined && legacy)
  console.error('note: using the legacy bare namespace eip155 (--legacy-namespace)');
const namespace = explicit ?? (legacy ? LEGACY_NAMESPACE : undefined);
const from = checked(values.from, '--from');
const needNamespace = (): string => {
  if (namespace === undefined) throw new Error('give --namespace eip155:<chain id>');
  return namespace;
};

const keyFile = process.env['AA_OPS_KEY_FILE'];
const seedFile = process.env['AA_CONCORDIUM_SEED_FILE'];
const ownerAccount = process.env['AA_OWNER_ACCOUNT'];
const publicKeyHex = process.env['AA_OPS_PUBLIC_KEY'];
const ops = createOps({
  ...(keyFile ? { keyFile } : {}),
  ...(publicKeyHex ? { publicKeyHex } : {}),
  // with a sponsor service, every transaction is one the sponsor pays for (see AA_OPS_SPONSOR_URL below)
  ...(process.env['AA_OPS_SPONSOR_URL'] ? { sponsorUrl: process.env['AA_OPS_SPONSOR_URL'] } : {}),
  ...(seedFile ? { seedFile } : {}),
  ...(ownerAccount ? { ownerAccount } : {}),
  ownerCred: Number(process.env['AA_OWNER_CRED'] ?? '0'),
  ownerIdentity: Number(process.env['AA_OWNER_IDENTITY'] ?? '0'),
  namespace: namespace ?? configured,
});

if (command === 'status') console.log(JSON.stringify(await ops.status(namespace), null, 2));
else if (command === 'set-reference')
  console.log(
    JSON.stringify(
      await ops.setExternalReference(needNamespace(), {
        ...(values.token !== undefined ? { tokenId: values.token } : {}),
        ...(from !== undefined ? { from } : {}),
      }),
      null,
      2,
    ),
  );
else if (command === 'revoke-key')
  console.log(
    JSON.stringify(await ops.revokeKey(needNamespace(), { dryRun: values['dry-run'] === true }), null, 2),
  );
else if (command === 'bind')
  console.log(JSON.stringify({ bound: ops.evmAddress, ...(await ops.bind()) }, null, 2));
else if (command === 'register')
  console.log(
    JSON.stringify(
      {
        registeredFor: ops.evmAddress ?? 'the public key in AA_OPS_PUBLIC_KEY',
        ...(values['dry-run'] === true ? await ops.register({ dryRun: true }) : await ops.register()),
      },
      null,
      2,
    ),
  );
else if (command === 'revoke') console.log(JSON.stringify(await ops.revoke(undefined, namespace), null, 2));
else if (command === 'submit-proof') {
  const path = positionals[1];
  if (!path) throw new Error('usage: ops submit-proof <proof.json>');
  const info = statSync(path);
  if (!info.isFile() || info.size > 16_384)
    throw new Error('the proof must be a regular file of at most 16384 bytes');
  const proof: unknown = JSON.parse(readFileSync(path, 'utf8'));
  console.log(
    JSON.stringify(
      values['dry-run'] === true
        ? await ops.submitProof(proof, { dryRun: true })
        : await ops.submitProof(proof),
      null,
      2,
    ),
  );
} else if (command === 'log-anchor') {
  // Anchors the head of the seller's receipt log on Concordium: one register-data transaction from the seller's own account.
  const logPath = values.log;
  const anchorsPath = values.anchors;
  const address = process.env['AA_ANCHOR_ADDRESS'];
  const keyFile = process.env['AA_ANCHOR_KEY_FILE'];
  if (!logPath || !anchorsPath || !address || !keyFile)
    throw new Error(
      'usage: AA_ANCHOR_ADDRESS=<seller account> AA_ANCHOR_KEY_FILE=<its key file> ops log-anchor --log <receipt-log.jsonl> --anchors <log-anchors.jsonl> [--dry-run]',
    );
  const entries = (await readJsonLinesFile(logPath)) ?? [];
  const verified = verifyReceiptLog(entries);
  if (!verified.ok)
    throw new Error(
      `the log does not verify (entry ${verified.break.seq ?? '?'}: ${verified.break.reason}): nothing is anchored`,
    );
  const node = (process.env['AA_CCD_NODE'] ?? 'grpc.testnet.concordium.com:20000').split(':');
  const sender = createAnchorSender({
    address,
    keyHex: await readCcdKeyFile(keyFile, 'log anchor'),
    host: node[0]!,
    port: Number(node[1] ?? '20000'),
    useTls: process.env['AA_CCD_NODE_TLS'] !== 'off',
  });
  const outcome = await anchorHead({
    head: verified.head,
    anchorsFile: anchorsPath,
    sender,
    ...(lastAnchoredSeq((await readJsonLinesFile(anchorsPath)) ?? []) !== undefined
      ? { lastAnchoredSeq: lastAnchoredSeq((await readJsonLinesFile(anchorsPath)) ?? [])! }
      : {}),
    dryRun: values['dry-run'] === true,
  });
  console.log(
    JSON.stringify(
      typeof outcome === 'string'
        ? { result: outcome }
        : {
            dryRun: outcome.record === null,
            claim: outcome.claim,
            bytes: outcome.dataHex.length / 2,
            registerDataLimitBytes: REGISTER_DATA_MAX_BYTES,
            dataHex: outcome.dataHex,
            ...(outcome.record ? { anchor: outcome.record } : {}),
          },
      null,
      2,
    ),
  );
} else if (command === 'mandate') {
  const sub = positionals[1];
  const tokenId = values.token;
  const dryRun = values['dry-run'] === true;
  if (sub === 'show') console.log(JSON.stringify(await ops.mandateOf(tokenId), null, 2));
  else if (sub === 'set') {
    let value = values.value;
    if (value === undefined) {
      if (ownerAccount === undefined || values.exp === undefined)
        throw new Error(
          'give --value, or --exp with at least one of --max, --asset and --payee (and AA_OWNER_ACCOUNT)',
        );
      value = buildMandate({
        owner: ownerAccount,
        net: namespace ?? configured,
        exp: values.exp,
        ...(values.asset !== undefined ? { asset: values.asset } : {}),
        ...(values.max !== undefined ? { max: values.max } : {}),
        ...(values.payee !== undefined && values.payee.length > 0 ? { payees: values.payee } : {}),
      });
    }
    console.log(
      JSON.stringify(await ops.setMandate({ value, ...(tokenId ? { tokenId } : {}), dryRun }), null, 2),
    );
  } else if (sub === 'clear')
    console.log(
      JSON.stringify(
        await ops.clearMandate({ ...(tokenId ? { tokenId } : {}), dryRun, expired: values.expired === true }),
        null,
        2,
      ),
    );
  else throw new Error('usage: ops mandate <show|set|clear> ...');
} else if (command === 'attest') {
  const sub = positionals[1];
  if (sub === 'show') console.log(JSON.stringify(await ops.attestationOf(values.token), null, 2));
  else if (sub === 'set') {
    if (values.file === undefined) throw new Error('give --file <presentation.json>');
    let requirement;
    if (values['requirement-file'] !== undefined) {
      const parsed = parseAttestationRequirement(
        JSON.parse(readFileSync(values['requirement-file'], 'utf8')),
      );
      if (!parsed.ok) throw new Error(`the requirement file is not usable: ${parsed.why}`);
      requirement = parsed.requirement;
    }
    console.log(
      JSON.stringify(
        await ops.setAttestation({
          file: values.file,
          ...(values.token ? { tokenId: values.token } : {}),
          ...(requirement ? { requirement } : {}),
          dryRun: values['dry-run'] === true,
        }),
        null,
        2,
      ),
    );
  } else throw new Error('usage: ops attest <show|set> ...');
} else if (command === 'card') {
  if (positionals[1] !== 'set')
    throw new Error('usage: ops card set --uri <https url> --file <card.json> [--token <hex>] [--dry-run]');
  if (values.uri === undefined || values.file === undefined) throw new Error('give --uri and --file');
  console.log(
    JSON.stringify(
      await ops.setCard({
        uri: values.uri,
        file: values.file,
        ...(values.token ? { tokenId: values.token } : {}),
        dryRun: values['dry-run'] === true,
      }),
      null,
      2,
    ),
  );
} else if (command === 'rotate') {
  const newKeyFile = values['new-key-file'];
  if (newKeyFile === undefined) throw new Error('usage: ops rotate --new-key-file <path>');
  if (keyFile === undefined) throw new Error('rotating needs AA_OPS_KEY_FILE, the key being replaced');
  const payTo = process.env['AA_SELLER_PAY_TO'];
  if (payTo === undefined)
    throw new Error('set AA_SELLER_PAY_TO: the gate verdicts are asked for a payment to it');
  const dataDir = process.env['AA_DATA_DIR'];
  const pinBookPath = process.env['AA_OPS_PIN_BOOK'] ?? (dataDir ? join(dataDir, 'pins.json') : undefined);
  const requirements = {
    scheme: 'exact',
    network: NETWORK,
    asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    amount: values.amount ?? '1000',
    payTo,
    maxTimeoutSeconds: 60,
    extra: { name: 'USDC', version: '2' },
  } as const;
  const ns = namespace ?? configured;
  /** The registry's answer for a key, and the gate's verdict for a payment signed by it. Prints, never signs for real. */
  const describeKey = async (label: string, file: string, forOps: ReturnType<typeof createOps>) => {
    const state = await forOps.status(ns);
    const verdict = await gateVerdict({
      keyFile: file,
      requirements: { ...requirements },
      ...(pinBookPath ? { pinBookPath } : {}),
      mandate: 'enforce',
    });
    return {
      [label]: {
        address: state.evmAddress,
        keyUnder: ns,
        key: state.key,
        agent: state.agent,
        gateVerdict: {
          accepted: verdict.accepted,
          reason: verdict.reason,
          pin: verdict.pin,
          receiptId: verdict.receiptId,
        },
      },
    };
  };
  const newOps = createOps({
    keyFile: newKeyFile,
    ...(seedFile ? { seedFile } : {}),
    ...(ownerAccount ? { ownerAccount } : {}),
    namespace: ns,
  });
  const report = await ops.rotate({
    newKeyFile,
    namespace: ns,
    afterStep: async (step) => {
      const state = {
        ...(await describeKey('oldKey', keyFile, ops)),
        ...(await describeKey('newKey', newKeyFile, newOps)),
      };
      console.log(JSON.stringify({ step, state }, null, 2));
    },
  });
  console.log(
    JSON.stringify({ rotated: { from: report.oldKey, to: report.newKey, token: report.token } }, null, 2),
  );
} else
  throw new Error(
    'usage: ops <status|bind|register|revoke|set-reference|revoke-key|submit-proof <proof.json>|mandate <show|set|clear>|attest <show|set>|card set|rotate --new-key-file <path>> [--namespace <ns>] [--token <hex>] [--from <ns>] [--legacy-namespace]',
  );
