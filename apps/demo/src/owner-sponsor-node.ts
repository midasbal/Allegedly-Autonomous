import { credentials } from '@grpc/grpc-js';
import {
  AccountAddress,
  BlockHash,
  ContractAddress,
  Parameter,
  ReceiveName,
  Transaction,
  TransactionHash,
  buildBasicAccountSigner,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { type ChainReader, type OwnerTransactionRecord } from '@allegedly-autonomous/core';
import type { OwnerSponsorChain } from './owner-sponsor.js';

/**
 * The node side of the owner sponsor: it simulates a call as its sender, adds the sponsor's signature to a transaction the sender
 * signed, submits it, and reads what it cost once it is finalized. The sponsor's key is held only inside the signer built here.
 */
export function ownerSponsorNode(options: {
  reader: ChainReader;
  host: string;
  port: number;
  useTls: boolean;
  sponsorKeyHex: string;
}): OwnerSponsorChain {
  const node = new ConcordiumGRPCNodeClient(
    options.host,
    options.port,
    options.useTls ? credentials.createSsl() : credentials.createInsecure(),
  );
  const sponsorSigner = buildBasicAccountSigner(options.sponsorKeyHex);
  return {
    reader: options.reader,
    async simulate(tx: OwnerTransactionRecord) {
      const block = await options.reader.finalizedBlock();
      const simulated = await node.invokeContract(
        {
          contract: ContractAddress.create(BigInt(tx.contract.index), BigInt(tx.contract.subindex)),
          method: ReceiveName.fromString(tx.receiveName),
          parameter: Parameter.fromHexString(tx.parameterHex),
          invoker: AccountAddress.fromBase58(tx.sender),
        },
        BlockHash.fromHexString(block.hash),
      );
      return simulated.tag === 'success'
        ? { ok: true, detail: `${simulated.usedEnergy.value.toString()} energy` }
        : {
            ok: false,
            detail: JSON.stringify(simulated.reason, (_k, v: unknown) =>
              typeof v === 'bigint' ? v.toString() : v,
            ),
          };
    },
    async cosignAndSubmit(signableJson) {
      const signable = Transaction.signableFromJSON(signableJson as never);
      if (signable.version !== 1) throw new Error('only version 1 transactions can be sponsored');
      const sponsored = await Transaction.sponsor(signable, sponsorSigner);
      const hash = await node.sendTransaction(Transaction.finalize(sponsored));
      return hash.toString();
    },
    async waitFinalized(hash) {
      const id = TransactionHash.fromHexString(hash);
      const finalized = await node.waitForTransactionFinalization(id, 120_000);
      const summary = finalized.summary;
      if (!summary) throw new Error('the transaction summary is missing');
      const failed = summary.type === 'accountTransaction' && summary.transactionType === 'failed';
      // the fee the SPONSOR paid is what the chain says the transaction cost
      const found = options.reader.transactionByHash ? await options.reader.transactionByHash(hash) : null;
      return {
        block: finalized.blockHash.toString(),
        success: !failed,
        feeMicroCcd: found === null || found.cost === null ? null : BigInt(found.cost),
      };
    },
  };
}
