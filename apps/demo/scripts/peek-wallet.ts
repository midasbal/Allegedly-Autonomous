// Read only: what getAgentWallet and agentOf say about a token at the last finalized block.
//
//   tsx scripts/peek-wallet.ts <token id>...
import {
  ATTESTATION_KEY,
  GrpcWebChainReader,
  MANDATE_KEY,
  TESTNET_REGISTRY,
  readAgentOf,
  readAgentWallet,
  readMetadata,
} from '@allegedly-autonomous/core';

const reader = new GrpcWebChainReader();
const block = await reader.finalizedBlock();
for (const token of process.argv.slice(2)) {
  const wallet = await readAgentWallet(reader, TESTNET_REGISTRY, token, block.hash);
  const agent = await readAgentOf(reader, TESTNET_REGISTRY, token, block.hash);
  // the owner's entries on the token: an owner mandate and an owner attestation anchor (whether set, and its length)
  const mandate = await readMetadata(reader, TESTNET_REGISTRY, token, MANDATE_KEY, block.hash);
  const anchor = await readMetadata(reader, TESTNET_REGISTRY, token, ATTESTATION_KEY, block.hash);
  console.log(
    JSON.stringify({
      token,
      mandate:
        mandate.record.valueHex === null
          ? 'none'
          : Buffer.from(mandate.record.valueHex, 'hex').toString('latin1'),
      attestationAnchorBytes: anchor.record.valueHex === null ? null : anchor.record.valueHex.length / 2,
    }),
  );
  console.log(
    JSON.stringify({
      token,
      block: block.height,
      getAgentWallet: wallet.record.wallet,
      returnHex: wallet.read.returnHex,
      agentOf:
        agent.record === null
          ? null
          : { owner: agent.record.owner, status: agent.record.status, agentWallet: agent.record.agentWallet },
    }),
  );
}
process.exit(0);
