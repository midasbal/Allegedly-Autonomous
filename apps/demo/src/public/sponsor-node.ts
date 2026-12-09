import { credentials } from '@grpc/grpc-js';
import {
  AccountAddress,
  BlockHash,
  ContractAddress,
  Parameter,
  ReceiveName,
  buildBasicAccountSigner,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import {
  sponsorSignOwnerTransaction,
  type ChainReader,
  type OwnerTransactionRecord,
} from '@allegedly-autonomous/core';
import type { PublicSponsorChain } from './sponsor.js';

/**
 * The node side of the public sponsor: it asks a node whether a call would be accepted (run as its sender), signs as the sponsor
 * (and only signs: the wallet submits), and reads an account's next nonce. The sponsor's key is held only inside the signer built
 * here. Reads of the chain's state go through `reader` (the failover reader); this client is used for the three things a reader
 * does not offer.
 */
export function publicSponsorNode(options: {
  reader: ChainReader;
  host: string;
  port: number;
  useTls: boolean;
  sponsorKeyHex: string;
}): PublicSponsorChain {
  const node = new ConcordiumGRPCNodeClient(
    options.host,
    options.port,
    options.useTls ? credentials.createSsl() : credentials.createInsecure(),
  );
  const signer = buildBasicAccountSigner(options.sponsorKeyHex);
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
    cosign: (tx) => sponsorSignOwnerTransaction(tx, signer),
    async nextNonce(account) {
      const next = await node.getNextAccountNonce(AccountAddress.fromBase58(account));
      return next.nonce.value;
    },
  };
}
