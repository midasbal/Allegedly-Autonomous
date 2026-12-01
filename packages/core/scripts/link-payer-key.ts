// Registers a fresh agent on the Concordium testnet that carries an EVM key as its external reference.
// The key must already be bound to the owner account in the CIS-8 key registry.
//
// Required environment variables (paths point to files outside the repository, nothing secret is stored in it):
//   AA_CONCORDIUM_SEED_FILE  file holding the owner wallet's 24-word seed phrase
//   AA_OWNER_ACCOUNT         the owner's Concordium account address (base58)
//   AA_OWNER_CRED            the credential number of the owner account under the seed (default 0)
//   AA_AGENT_KEY_FILE        file holding the EVM key to link (0x-prefixed 32-byte hex)
import { readFileSync } from 'node:fs';
import { credentials } from '@grpc/grpc-js';
import { mnemonicToSeedSync } from '@scure/bip39';
import {
  AccountAddress,
  AccountTransactionType,
  CcdAmount,
  ConcordiumHdWallet,
  ContractAddress,
  Energy,
  Parameter,
  ReceiveName,
  TransactionExpiry,
  buildBasicAccountSigner,
  signTransaction,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { privateKeyToAccount } from 'viem/accounts';
import { GrpcWebChainReader, TESTNET_REGISTRY, bytesToHex, hexToBytes, type Hex } from '../src/index.js';

const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`set ${name}`);
  return v;
};

const seedHex = bytesToHex(mnemonicToSeedSync(readFileSync(env('AA_CONCORDIUM_SEED_FILE'), 'utf8').trim()));
const ownerAccount = env('AA_OWNER_ACCOUNT');
const cred = Number(process.env['AA_OWNER_CRED'] ?? '0');
const agentKey = privateKeyToAccount(readFileSync(env('AA_AGENT_KEY_FILE'), 'utf8').trim() as Hex);
const signingKey = ConcordiumHdWallet.fromHex(seedHex, 'Testnet')
  .getAccountSigningKey(0, 0, cred)
  .toString('hex');

const reader = new GrpcWebChainReader();
const block = await reader.finalizedBlock();
const registry = TESTNET_REGISTRY.agentRegistry;
const moduleRef = await reader.moduleRefAt(registry, block.hash);
const parameterHex = await reader.encodeParameter({
  moduleRef,
  contractName: 'CIS-8004',
  entrypoint: 'register',
  blockHash: block.hash,
  json: {
    agent_uri: { None: [] },
    metadata_hash: { None: [] },
    initial_metadata: [],
    external_reference: {
      Some: [
        {
          contract_address: {
            index: Number(TESTNET_REGISTRY.keyRegistry.index),
            subindex: Number(TESTNET_REGISTRY.keyRegistry.subindex),
          },
          kind: {
            Cis8: [
              {
                key_type: 'secp256k1-uncompressed',
                namespace: 'eip155',
                public_key: [...hexToBytes(agentKey.publicKey)],
              },
            ],
          },
        },
      ],
    },
  },
});

const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const sender = AccountAddress.fromBase58(ownerAccount);
const nonce = await node.getNextAccountNonce(sender);
const transaction = {
  type: AccountTransactionType.Update,
  header: { expiry: TransactionExpiry.futureMinutes(10), nonce: nonce.nonce, sender },
  payload: {
    amount: CcdAmount.zero(),
    address: ContractAddress.create(BigInt(registry.index), BigInt(registry.subindex)),
    receiveName: ReceiveName.fromString('CIS-8004.register'),
    message: Parameter.fromHexString(parameterHex),
    maxContractExecutionEnergy: Energy.create(30000),
  },
};
const signature = await signTransaction(transaction, buildBasicAccountSigner(signingKey));
const hash = await node.sendAccountTransaction(transaction, signature);
const finalized = await node.waitForTransactionFinalization(hash, 120000);
const summary = finalized.summary;
if (!summary) throw new Error('the transaction summary is missing');
if (summary.type === 'accountTransaction' && summary.transactionType === 'failed') {
  throw new Error(`the register transaction ${hash.toString()} was rejected`);
}
console.log(`register transaction ${hash.toString()} finalized in block ${finalized.blockHash.toString()}`);
