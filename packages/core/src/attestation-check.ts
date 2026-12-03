import {
  ATTESTATION_KEY,
  anchorText,
  parseAnchor,
  type AttestationDecoded,
  type AttestationRequirement,
} from './attestation.js';
import { checkAttestation, type ConcordiumNetworkName } from './attestation-sdk.js';
import { ChainReadError } from './chain/pacer.js';
import type { BlockInfo, ChainReader } from './chain/reader.js';
import { readAgentOf, readMetadata } from './registry.js';
import { badgeShort } from './token-address.js';
import type { ReceiptNodeReadV2 } from './types-v2.js';
import type { RegistryAddresses } from './types.js';

/**
 * The hash an agent's owner anchored on its token, read at the reader's last finalized block: the 64 hex characters of the
 * `v=1;sha256=` entry at aa/attestation, or null when there is no entry or it is not exactly that grammar. A seller asks this
 * before it keeps an upload, so it only ever keeps a presentation its owner anchored.
 */
export async function readAttestationAnchor(
  reader: ChainReader,
  registry: RegistryAddresses,
  token: string,
): Promise<{ block: BlockInfo; sha256: string | null }> {
  const session = reader.session?.();
  const r = session ?? reader;
  const block = await r.finalizedBlock();
  if (!block.finalized)
    throw new ChainReadError('block_unavailable', 'the reader returned a block that is not finalized');
  const { record } = await readMetadata(r, registry, token, ATTESTATION_KEY, block.hash);
  const text = anchorText(record.valueHex);
  return { block, sha256: text === null ? null : parseAnchor(text) };
}

/** What `allegedly attest check` and `ops attest set` found out about one presentation for one agent token. */
export interface TokenAttestationCheck {
  block: BlockInfo;
  token: string;
  tokenAddress: string;
  /** The owner the check was made for: the one given, or the agent's owner on chain. */
  owner: string | null;
  agentStatus: 'Active' | 'Revoked' | null;
  /** The owner of the agent on chain at the block, or null when there is no such agent. */
  agentOwner: string | null;
  /** The text at aa/attestation at the block, or the candidate that was given in its place. */
  anchor: string | null;
  anchorSource: 'chain' | 'given';
  decoded: AttestationDecoded;
  nodeReads: ReceiptNodeReadV2[];
}

/**
 * Runs every check the gate runs on an owner attestation for one agent token, at one finalized block: the same function, on
 * the same reads. It leaves out only the payment. `anchor` stands in for what is stored at aa/attestation, so an owner can
 * check a presentation BEFORE anchoring it (that is what `ops attest set` does); without it, the anchor is read from the
 * chain at the block. `owner` stands in for the agent's owner; without it, the owner on chain is used.
 */
export async function checkAttestationForToken(args: {
  reader: ChainReader;
  registry: RegistryAddresses;
  network: ConcordiumNetworkName;
  token: string;
  presentation: unknown;
  requirement: AttestationRequirement;
  /** A finalized block. Default: the reader's last finalized block. */
  blockHash?: string;
  anchor?: string;
  owner?: string;
}): Promise<TokenAttestationCheck> {
  const session = args.reader.session?.();
  const reader = session ?? args.reader;
  const block =
    args.blockHash === undefined ? await reader.finalizedBlock() : await reader.blockInfo(args.blockHash);
  if (!block.finalized) throw new ChainReadError('block_unavailable', 'the block is not finalized');
  if (args.blockHash !== undefined) await session?.confirmBlock(block);
  const agent = await readAgentOf(reader, args.registry, args.token, block.hash);
  const owner = args.owner ?? agent.record?.owner ?? null;
  let anchor: string | null;
  let anchorSource: 'chain' | 'given';
  if (args.anchor !== undefined) {
    anchor = args.anchor;
    anchorSource = 'given';
  } else {
    anchor = anchorText(
      (await readMetadata(reader, args.registry, args.token, ATTESTATION_KEY, block.hash)).record.valueHex,
    );
    anchorSource = 'chain';
  }
  const tokenAddress = badgeShort(args.registry, args.token);
  const base = {
    block,
    token: args.token,
    tokenAddress,
    owner,
    agentStatus: agent.record?.status ?? null,
    agentOwner: agent.record?.owner ?? null,
    anchor,
    anchorSource,
  };
  if (owner === null) {
    // no agent of this token and no owner given: nothing can be bound to, so nothing is read
    const { decoded } = await checkAttestation({
      reader,
      presentation: args.presentation,
      anchor,
      requirement: args.requirement,
      tokenAddress,
      owner: '',
      block,
      network: args.network,
    });
    return { ...base, decoded, nodeReads: [] };
  }
  const { decoded, nodeReads } = await checkAttestation({
    reader,
    presentation: args.presentation,
    anchor,
    requirement: args.requirement,
    tokenAddress,
    owner,
    block,
    network: args.network,
  });
  return { ...base, decoded, nodeReads };
}
