// Sets an agent's registered wallet (CIS-8004 setAgentWallet). The NEW wallet proves control with an account signature over the
// canonical 162-byte message of the CIS-8004 specification (section "setAgentWallet signed message"):
//
//   "CIS-8004/v1/setAgentWallet" (26 ASCII bytes) | token_id (8, LE) | owner (32) | new_wallet (32) | wallet_set_nonce (8, LE)
//   | deadline (8, LE, milliseconds) | contract_address (index 8 LE, subindex 8 LE) | genesis_hash (32)
//
// and the OWNER of the token (a CIS-2 owner, here the agent's owner account) sends the transaction.
//
//   tsx scripts/set-agent-wallet.ts <token> <new wallet address> <new wallet key file> <owner address> <owner key file> [--go]
//
// Without --go this is a DRY RUN: the node simulates the update as the owner at the last finalized block, and nothing is signed
// by the owner or sent. With --go it sends ONE transaction (counted against the budget), only if the dry run succeeded. Keys are
// read from files and never printed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { credentials } from '@grpc/grpc-js';
import {
  AccountAddress,
  AccountTransactionType,
  BlockHash,
  CcdAmount,
  ContractAddress,
  Energy,
  Parameter,
  ReceiveName,
  TransactionExpiry,
  buildBasicAccountSigner,
  signTransaction,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { GrpcWebChainReader, TESTNET_REGISTRY, hexToBytes } from '@allegedly-autonomous/core';

const [token, newWallet, newWalletKeyFile, ownerAddress, ownerKeyFile, flag] = process.argv.slice(2);
if (!token || !newWallet || !newWalletKeyFile || !ownerAddress || !ownerKeyFile)
  throw new Error('usage: <token> <new wallet> <new wallet key file> <owner> <owner key file> [--go]');
const go = flag === '--go';
const key = (file: string): string => readFileSync(file, 'utf8').trim();

const reader = new GrpcWebChainReader();
const block = await reader.finalizedBlock();
const contract = TESTNET_REGISTRY.agentRegistry;
const moduleRef = await reader.moduleRefAt(contract, block.hash);
const genesis = await reader.genesisHash();
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());

const u64le = (n: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
};
const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

// the wallet-set nonce, which the contract bumps on every setAgentWallet and on every transfer of the token
const nonceParameter = await reader.encodeParameter({
  moduleRef,
  contractName: 'CIS-8004',
  entrypoint: 'getAgentWalletNonce',
  blockHash: block.hash,
  json: token,
});
const nonceReturn = await reader.invoke({
  contract,
  contractName: 'CIS-8004',
  entrypoint: 'getAgentWalletNonce',
  parameterHex: nonceParameter,
  blockHash: block.hash,
});
// the response is `(nonce: Byte^8)` in the specification; the node returns one byte more in front of it (observed: see the
// message below if it is not what is expected), which is read as a length or tag byte only if it is 08 or 01
const nonceAll = hexToBytes(nonceReturn);
console.log(`getAgentWalletNonce returned ${nonceAll.length} bytes: ${nonceReturn}`);
const nonceBytes = nonceAll.length === 9 ? nonceAll.slice(1) : nonceAll;
if (nonceBytes.length !== 8) throw new Error(`the nonce is ${nonceBytes.length} bytes, not 8`);
let nonce = new DataView(nonceBytes.buffer, nonceBytes.byteOffset, 8).getBigUint64(0, true);

// the deadline, in milliseconds since the epoch. The contract's validity window is "implementation-defined", so the dry runs try
// several distances; the one that is sent is the one the node accepted.
const tokenLe = Uint8Array.from(hexToBytes(token));
if (tokenLe.length !== 8) throw new Error('a token id is 8 bytes (16 hex characters)');
const messageFor = (deadlineMs: bigint): Uint8Array => {
  const message = concat(
    new TextEncoder().encode('CIS-8004/v1/setAgentWallet'),
    tokenLe,
    new Uint8Array(AccountAddress.fromBase58(ownerAddress).decodedAddress),
    new Uint8Array(AccountAddress.fromBase58(newWallet).decodedAddress),
    u64le(nonce),
    u64le(deadlineMs),
    u64le(BigInt(contract.index)),
    u64le(BigInt(contract.subindex)),
    hexToBytes(genesis),
  );
  if (message.length !== 162)
    throw new Error(`the message is ${message.length} bytes, the specification says 162`);
  return message;
};

const owner = AccountAddress.fromBase58(ownerAddress);
const address = ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex));
const plain = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
const u32le = (n: number): Uint8Array => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, true);
  return out;
};

// The specification leaves two things open: whether the new wallet signs the 162 bytes themselves or a hash of them, and how
// "the standard Concordium account signature serialization" writes the counts. Each combination is asked of the node as a DRY
// RUN (a simulated update as the owner: nothing is sent), and only one the node accepts is ever used.
type Variant = {
  prep: 'raw' | 'sha256' | 'wallet';
  counts: 'u8' | 'u32' | 'bare';
  /** A length written in front of each signature: the transaction-signature wire form has a u16 big-endian one. */
  sigLen: 'none' | 'u16be' | 'u16le' | 'tag';
};
// What the node accepted (observed): the signature is over the raw 162 bytes, and each key's signature is written as
// `index, 00 (the Ed25519 scheme tag), 64 bytes` inside `credential count, credential index, key count`. That is the form the
// hosted Agent Registry MCP service's builder produces ("wrapped raw ed25519 signature as AccountSignatures {0: {0: Ed25519}}").
// The other combinations are kept only so the dry-run search can say, if the node changes, which one it takes.
const variants: Variant[] = [
  { prep: 'raw', counts: 'u8', sigLen: 'tag' },
  ...(['raw', 'sha256', 'wallet'] as const).flatMap((prep) =>
    (['none', 'u16be', 'u16le'] as const).map((sigLen) => ({ prep, counts: 'u8' as const, sigLen })),
  ),
];
async function attempt(variant: Variant, deadlineMs: bigint) {
  const message = messageFor(deadlineMs);
  // raw: the 162 bytes. sha256: their hash. wallet: what a wallet's signMessage signs: the hash of the signing account's address,
  // eight zero bytes and the message
  const bytes =
    variant.prep === 'raw'
      ? message
      : variant.prep === 'sha256'
        ? new Uint8Array(createHash('sha256').update(message).digest())
        : new Uint8Array(
            createHash('sha256')
              .update(AccountAddress.fromBase58(newWallet!).decodedAddress)
              .update(new Uint8Array(8))
              .update(message)
              .digest(),
          );
  // the new wallet signs it: one credential, one key, an ed25519 signature
  const signed = await buildBasicAccountSigner(key(newWalletKeyFile!)).sign(
    bytes.slice().buffer as ArrayBuffer,
  );
  const credentials0 = Object.entries(signed);
  const count = (n: number): Uint8Array => (variant.counts === 'u32' ? u32le(n) : Uint8Array.of(n));
  const serialized =
    variant.counts === 'bare'
      ? hexToBytes(Object.values(Object.values(signed)[0] as Record<string, string>)[0]!)
      : concat(
          count(credentials0.length),
          ...credentials0.flatMap(([cred, keys]) => [
            Uint8Array.of(Number(cred)),
            count(Object.keys(keys).length),
            ...Object.entries(keys).map(([index, signature]) => {
              const raw = hexToBytes(signature as string);
              const prefix =
                variant.sigLen === 'none'
                  ? new Uint8Array(0)
                  : variant.sigLen === 'tag'
                    ? Uint8Array.of(0)
                    : variant.sigLen === 'u16be'
                      ? Uint8Array.of(raw.length >> 8, raw.length & 0xff)
                      : Uint8Array.of(raw.length & 0xff, raw.length >> 8);
              return concat(Uint8Array.of(Number(index)), prefix, raw);
            }),
          ]),
        );
  const json = {
    token_id: token,
    new_wallet: newWallet,
    deadline: new Date(Number(deadlineMs)).toISOString(),
    signature: [...serialized],
  };
  const parameterHex = await reader.encodeParameter({
    moduleRef,
    contractName: 'CIS-8004',
    entrypoint: 'setAgentWallet',
    blockHash: block.hash,
    json,
  });
  const simulated = await node.invokeContract(
    {
      contract: address,
      method: ReceiveName.fromString('CIS-8004.setAgentWallet'),
      parameter: Parameter.fromHexString(parameterHex),
      invoker: owner,
    },
    BlockHash.fromHexString(block.hash),
  );
  return { simulated, parameterHex, json, length: serialized.length };
}

console.log(`nonce ${nonce}, block ${block.height}`);
let accepted: Awaited<ReturnType<typeof attempt>> | undefined;
const nonceRead = nonce;
search: for (const seconds of [300]) {
  // the nonce as read, and (in case the leading byte of the nine is part of it) the one the first eight bytes make
  for (const candidate of [
    nonceRead,
    new DataView(nonceAll.buffer, nonceAll.byteOffset, 8).getBigUint64(0, true),
  ]) {
    nonce = candidate;
    console.log(`-- nonce ${nonce}`);
    for (const variant of variants) {
      // whole seconds: a JSON timestamp may be read at second resolution, and the signed deadline must be the one the contract reads
      const tried = await attempt(variant, BigInt(Math.floor(Date.now() / 1000 + seconds) * 1000));
      const outcome =
        tried.simulated.tag === 'success'
          ? `ACCEPTED (${tried.simulated.usedEnergy.value.toString()} energy used)`
          : `rejected ${(tried.simulated.reason as { rejectReason?: unknown }).rejectReason}`;
      console.log(
        `DRY RUN deadline +${seconds}s, ${variant.prep} / ${variant.counts} counts (${tried.length} bytes): ${outcome}`,
      );
      if (tried.simulated.tag === 'success') {
        accepted = tried;
        break search;
      }
    }
  }
}
if (accepted === undefined || accepted.simulated.tag !== 'success') {
  console.log('DRY RUN: no variant would be accepted by the node. Nothing was sent.');
  process.exit(1);
}
const simulated = accepted.simulated;
const parameterHex = accepted.parameterHex;
console.log('DRY RUN: the node would accept it.');
if (!go) process.exit(0);

const energy = Energy.create(BigInt(Math.max(30000, Math.ceil(Number(simulated.usedEnergy.value) * 2))));
const sender = owner;
const nextNonce = await node.getNextAccountNonce(sender);
const transaction = {
  type: AccountTransactionType.Update,
  header: { expiry: TransactionExpiry.futureMinutes(10), nonce: nextNonce.nonce, sender },
  payload: {
    amount: CcdAmount.zero(),
    address,
    receiveName: ReceiveName.fromString('CIS-8004.setAgentWallet'),
    message: Parameter.fromHexString(parameterHex),
    maxContractExecutionEnergy: energy,
  },
};
const signature = await signTransaction(transaction, buildBasicAccountSigner(key(ownerKeyFile)));
const hash = await node.sendAccountTransaction(transaction, signature);
const finalized = await node.waitForTransactionFinalization(hash, 120000);
const summary = finalized.summary;
if (summary?.type === 'accountTransaction' && summary.transactionType === 'failed')
  throw new Error(`the transaction ${hash.toString()} was rejected: ${plain(summary.rejectReason)}`);
console.log(`SENT: transaction ${hash.toString()} finalized in block ${finalized.blockHash.toString()}`);
process.exit(0);
