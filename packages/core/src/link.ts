// The two-way link between a CIS-8004 agent (Concordium) and an ERC-8004 agent (an EVM chain). Read only.
//
// What is checked, on both chains, at one pinned block each:
//   1. The CIS-8004 agent is Active, and it stands behind a CIS-8 key (its external reference). That key is bound in the CIS-8 key
//      registry to the agent's owner (the same check the gate makes), and the key's EVM address is A.
//   2. The agent's card (served now, whose hash the owner pinned on the Concordium chain) lists an ERC-8004 agent: a registry
//      `eip155:<chain id>:<registry address>` and an agent id. This is the CIS-8004 side naming the ERC-8004 agent.
//   3. On that ERC-8004 registry, the agent's wallet (getAgentWallet) is A: the same key. The registry only accepts a wallet that
//      signed for it (EIP-712), so the key's holder consented to being that agent's wallet.
//   4. The document at the ERC-8004 agent's tokenURI lists the CIS-8004 agent (the Concordium registry and the token). This is the
//      ERC-8004 side naming the CIS-8004 agent.
//
// What it does NOT say: anything about the ERC-8004 agent's owner. ERC-8004 says who owns the agent token; here that is whoever
// registered it, and nothing in this check ties that account to anyone. The link says that the SAME KEY is the wallet of the
// ERC-8004 agent and is bound, in CIS-8, to an identity-backed owner's agent, and that the two registries' cards name each other.
import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import type { ChainReader } from './chain/reader.js';
import {
  ccdChainId,
  checkAgentCard,
  contractCaip10,
  parseAgentCard,
  type CardEvidence,
  type CardFetcher,
  type CardRegistration,
} from './card.js';
import { bytesToHex, hexToBytes } from './bytes.js';
import { readKeyStatus } from './key-status.js';
import type { NetworkConfig } from './networks.js';
import { addressOfCompressedKey } from './payee.js';
import { compressPublicKey } from './payment.js';
import { readAgentOfWithKey, type ExternalKeyRecord } from './registry.js';

/** The ERC-8004 identity registries this software trusts, by EVM chain id. A card naming any other registry is not followed. */
export const ERC8004_IDENTITY_REGISTRIES: Readonly<Record<string, string>> = {
  // Base Sepolia. Checked against the reference source on 2026-12-04: getVersion 2.0.0, EIP-712 domain ERC8004IdentityRegistry 1.
  '84532': '0x8004A818BFB912233c491871b3d84c89A494BD9e',
};

const IDENTITY_ABI = parseAbi([
  'function ownerOf(uint256 agentId) view returns (address)',
  'function tokenURI(uint256 agentId) view returns (string)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
]);

/** What the link check needs from an EVM chain: the chain id, one pinned block, and eth_call at that block. */
export interface EvmCaller {
  chainId(): Promise<number>;
  /** The block every call of one check is made at. */
  pinnedBlock(): Promise<{ number: string; hash: string }>;
  /** An eth_call at the pinned block. Rejects when the call reverts. */
  call(args: { to: string; data: string; blockNumber: string }): Promise<string>;
}

export type LinkResult = 'pass' | 'fail' | 'warn' | 'skip';
export interface LinkCheck {
  name: string;
  result: LinkResult;
  detail: string;
}

export interface LinkErcSide {
  chainId: string;
  registry: string;
  agentId: string;
  /** The ERC-721 owner of the agent token. Reported, never trusted: the link says nothing about it. */
  owner: string | null;
  tokenUri: string | null;
  wallet: string | null;
}

export interface LinkReport {
  kind: 'two-way-link-check';
  ok: boolean;
  token: string;
  network: string;
  cis: {
    block: { height: string; hash: string };
    status: string | null;
    owner: string | null;
    agentUri: string | null;
    key: { namespace: string; address: string | null; compressed: string } | null;
  };
  evm: { chainId: string; block: { number: string; hash: string } } | null;
  erc: LinkErcSide[];
  checks: LinkCheck[];
  notice: string;
}

export const LINK_NOTICE =
  'What a passing link says: the same key is the wallet of the ERC-8004 agent (it signed for it) and is bound, in CIS-8, to the Concordium owner of the CIS-8004 agent, and the card each registry points at names the agent in the other. ' +
  'It says nothing about who owns the ERC-8004 agent token, and nothing about the agent. The EVM side is read at the latest block of one node, not at a finalized one, and the ERC-8004 side of the link is not hash-pinned (ERC-8004 has no hash).';

export interface LinkInput {
  reader: ChainReader;
  network: NetworkConfig;
  evm: EvmCaller;
  /** The CIS-8004 token, 16 lowercase hex characters. */
  token: string;
  fetchCard: CardFetcher;
  nowUnix?: number;
  /** Replaces the table of trusted ERC-8004 registries (a test, or an operator who has checked another registry). */
  registries?: Readonly<Record<string, string>>;
}

const tokenNumber = (token: string): string => {
  const bytes = hexToBytes(`0x${token}`);
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]!);
  return n.toString();
};

const ERC_REGISTRY = /^eip155:(0|[1-9][0-9]{0,19}):(0x[0-9a-fA-F]{40})$/;
const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const ZERO = '0x0000000000000000000000000000000000000000';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Strict base64 (standard alphabet, padded or not) to bytes, or null. This module runs in browsers: no Buffer. */
function base64Bytes(text: string): Uint8Array | null {
  const body = text.replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(body) || body.length % 4 === 1 || text.length - body.length > 2) return null;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of body) {
    value = (value << 6) | B64.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
      value &= (1 << bits) - 1;
    }
  }
  return new Uint8Array(out);
}

const decodeData = (uri: string): Uint8Array | null => {
  const match = /^data:application\/json(?:;charset=utf-8)?;base64,([A-Za-z0-9+/=]*)$/.exec(uri);
  return match === null ? null : base64Bytes(match[1]!);
};

/** The registrations of a card as the parser read them, or null when it is not a card. */
function registrationsOf(bytes: Uint8Array): CardRegistration[] | null {
  const parsed = parseAgentCard(bytes);
  return parsed.ok ? parsed.fields.registrations : null;
}

/** Checks the two-way link of one CIS-8004 agent. It never throws for a failed link: the failure is a check. */
export async function checkLink(input: LinkInput): Promise<LinkReport> {
  const { reader, network, token } = input;
  const registries = input.registries ?? ERC8004_IDENTITY_REGISTRIES;
  const checks: LinkCheck[] = [];
  const add = (name: string, result: LinkResult, detail: string): void =>
    void checks.push({ name, result, detail });

  const block = await reader.finalizedBlock();
  const agent = await readAgentOfWithKey(reader, network.registry, token, block.hash);
  const evidence: CardEvidence = await checkAgentCard({
    reader,
    registry: network.registry,
    genesisHash: network.genesisHash,
    token,
    blockHash: block.hash,
    fetchCard: input.fetchCard,
    ...(input.nowUnix !== undefined ? { nowUnix: input.nowUnix } : {}),
  });
  const report: LinkReport = {
    kind: 'two-way-link-check',
    ok: false,
    token,
    network: network.name,
    cis: {
      block: { height: block.height, hash: block.hash },
      status: agent.record?.status ?? null,
      owner: agent.record?.owner ?? null,
      agentUri: agent.record?.agentUri ?? null,
      key: null,
    },
    evm: null,
    erc: [],
    checks,
    notice: LINK_NOTICE,
  };

  // ---- 1. the CIS-8004 agent and the key it stands behind
  if (agent.record === null) {
    add('cis.agent', 'fail', `no agent ${token} in the ${network.name} agent registry at this block`);
    return report;
  }
  add(
    'cis.agent_active',
    agent.record.status === 'Active' ? 'pass' : 'fail',
    `the agent is ${agent.record.status}, owned by ${agent.record.owner}`,
  );
  const external: ExternalKeyRecord | null = agent.externalKey;
  let keyAddress: string | null = null;
  if (external === null) {
    add(
      'cis.key_bound',
      'fail',
      'the agent stands behind no CIS-8 key (it has no external reference), so there is no key to link',
    );
  } else if (
    external.contract.index !== network.registry.keyRegistry.index ||
    external.contract.subindex !== network.registry.keyRegistry.subindex
  ) {
    add(
      'cis.key_bound',
      'fail',
      `the agent's external reference is in the contract ${external.contract.index},${external.contract.subindex}, not the trusted key registry`,
    );
  } else if (!/^eip155(:[0-9]+)?$/.test(external.namespace)) {
    add(
      'cis.key_bound',
      'fail',
      `the agent's key is under the namespace ${external.namespace.slice(0, 40)}, which is not an EVM namespace`,
    );
  } else {
    let compressed: string | null = null;
    try {
      const bytes = hexToBytes(`0x${external.publicKey}`);
      compressed = bytes.length === 33 ? external.publicKey : bytesToHex(compressPublicKey(bytes));
    } catch {
      compressed = null;
    }
    keyAddress = compressed === null ? null : addressOfCompressedKey(compressed);
    if (compressed === null || keyAddress === null) {
      add('cis.key_bound', 'fail', "the agent's key is not a valid secp256k1 key");
    } else {
      report.cis.key = { namespace: external.namespace, address: keyAddress, compressed };
      const status = await readKeyStatus({
        reader,
        registry: network.registry,
        publicKey: compressed,
        namespaces: [external.namespace],
        trustedModules: network.trustedModules,
        block,
      });
      const selected = status.decoded?.selected ?? null;
      const bound =
        status.verdict.decision === 'accept' &&
        selected !== null &&
        selected.tokenId === token &&
        selected.keyOwner === agent.record.owner;
      add(
        'cis.key_bound',
        bound ? 'pass' : 'fail',
        bound
          ? `the key ${keyAddress} is bound under ${external.namespace} to the agent's owner ${agent.record.owner} and resolves to this agent (the gate's verdict: ${status.verdict.reason})`
          : `the key ${keyAddress} does not resolve to this agent for its owner: ${status.verdict.decision} ${status.verdict.reason}`,
      );
    }
  }

  // ---- 2. the CIS-8004 side names the ERC-8004 agent
  add(
    'cis.card_pinned',
    evidence.match === true ? 'pass' : 'fail',
    evidence.match === true
      ? 'the card served now is the card whose hash the owner pinned on the Concordium chain'
      : `the served card is not shown to be the pinned one (${evidence.fetch.ok ? 'its hash differs from the on-chain hash' : `fetch failed: ${evidence.fetch.error ?? 'no fetch'}`})`,
  );
  const cisCardRegistrations = evidence.card?.registrations ?? [];
  const ercEntries = cisCardRegistrations.filter((r) => ERC_REGISTRY.test(r.agentRegistry));
  const trusted = ercEntries.filter((r) => {
    const m = ERC_REGISTRY.exec(r.agentRegistry)!;
    const known = registries[m[1]!];
    return known !== undefined && sameAddress(known, m[2]!);
  });
  const selfEntry = cisCardRegistrations.some(
    (r) =>
      r.agentRegistry === contractCaip10(network.genesisHash, network.registry.agentRegistry) &&
      String(r.agentId) === tokenNumber(token),
  );
  add(
    'cis.card_names_itself',
    selfEntry ? 'pass' : 'warn',
    selfEntry
      ? 'the card lists this CIS-8004 agent among its registrations'
      : 'the card does not list this CIS-8004 agent among its registrations (only a warning: the badge names it)',
  );
  if (trusted.length === 0) {
    add(
      'link.cis_to_erc',
      'fail',
      ercEntries.length === 0
        ? 'the card lists no ERC-8004 agent'
        : `the card lists ${ercEntries.length} ERC-8004 registration(s), none in a registry this software trusts (${Object.entries(
            registries,
          )
            .map(([c, a]) => `eip155:${c}:${a}`)
            .join(', ')})`,
    );
    report.ok = false;
    return report;
  }

  // ---- 3. and 4. the ERC-8004 agent: wallet, and the card its tokenURI names
  const chainId = String(await input.evm.chainId());
  const pinned = await input.evm.pinnedBlock();
  report.evm = { chainId, block: pinned };
  for (const entry of trusted) {
    const m = ERC_REGISTRY.exec(entry.agentRegistry)!;
    const entryChain = m[1]!;
    const registry = m[2]!;
    const label = `erc[${entry.agentRegistry}#${String(entry.agentId)}]`;
    add(
      'link.cis_to_erc',
      'pass',
      `the pinned card lists the ERC-8004 agent ${String(entry.agentId)} in ${entry.agentRegistry}`,
    );
    if (entryChain !== chainId) {
      add(`${label}.chain`, 'fail', `the node is on EVM chain ${chainId}, not ${entryChain}`);
      continue;
    }
    const id = (() => {
      try {
        return BigInt(String(entry.agentId));
      } catch {
        return null;
      }
    })();
    if (id === null || id < 0n) {
      add(`${label}.agent`, 'fail', 'the agent id is not a number');
      continue;
    }
    const side: LinkErcSide = {
      chainId: entryChain,
      registry,
      agentId: id.toString(),
      owner: null,
      tokenUri: null,
      wallet: null,
    };
    report.erc.push(side);
    const read = async (functionName: 'ownerOf' | 'tokenURI' | 'getAgentWallet'): Promise<string | null> => {
      try {
        // the three functions each take the agent id and return one string or address
        const data = encodeFunctionData({ abi: IDENTITY_ABI, functionName, args: [id] } as never);
        const out = await input.evm.call({ to: registry, data, blockNumber: pinned.number });
        return decodeFunctionResult({
          abi: IDENTITY_ABI,
          functionName,
          data: out as `0x${string}`,
        } as never) as string;
      } catch {
        return null;
      }
    };
    side.owner = await read('ownerOf');
    if (side.owner === null) {
      add(`${label}.agent`, 'fail', `the registry has no agent ${id.toString()} (ownerOf reverted)`);
      continue;
    }
    side.tokenUri = await read('tokenURI');
    side.wallet = await read('getAgentWallet');
    add(
      `${label}.owner`,
      'warn',
      `the ERC-8004 agent is owned by ${side.owner}. The link proves nothing about this account`,
    );
    if (side.wallet === null || side.wallet === ZERO) {
      add(`${label}.wallet_is_key`, 'fail', 'the ERC-8004 agent has no wallet set');
    } else if (keyAddress === null) {
      add(`${label}.wallet_is_key`, 'fail', 'there is no CIS-8 key to compare the wallet with');
    } else {
      const same = sameAddress(side.wallet, keyAddress);
      add(
        `${label}.wallet_is_key`,
        same ? 'pass' : 'fail',
        same
          ? `the ERC-8004 wallet ${side.wallet} is the address of the key bound in CIS-8 to the owner of the CIS-8004 agent`
          : `the ERC-8004 wallet ${side.wallet} is not the CIS-8 key's address ${keyAddress}`,
      );
    }
    // the other direction: the document the ERC-8004 agent points at must name the CIS-8004 agent
    const uri = side.tokenUri;
    if (uri === null || uri === '') {
      add('link.erc_to_cis', 'fail', 'the ERC-8004 agent has no tokenURI');
      continue;
    }
    let bytes: Uint8Array | null = decodeData(uri);
    let how = 'a data URI';
    if (bytes === null) {
      if (!uri.startsWith('https://')) {
        add(
          'link.erc_to_cis',
          'fail',
          'the tokenURI is neither an https URL nor a JSON data URI, so the document it names cannot be read here',
        );
        continue;
      }
      how =
        uri === agent.record.agentUri
          ? 'the same URL as the CIS-8004 agent_uri'
          : 'a different URL than the CIS-8004 agent_uri';
      const fetched = await input.fetchCard(uri);
      bytes = fetched.ok ? fetched.bytes : null;
      if (bytes === null) {
        add(
          'link.erc_to_cis',
          'fail',
          `the document at the tokenURI could not be fetched (${fetched.ok ? '' : fetched.error})`,
        );
        continue;
      }
    }
    const registrations = registrationsOf(bytes);
    if (registrations === null) {
      add('link.erc_to_cis', 'fail', 'the document at the tokenURI is not an agent card');
      continue;
    }
    const names = registrations.some(
      (r) =>
        r.agentRegistry === contractCaip10(network.genesisHash, network.registry.agentRegistry) &&
        String(r.agentId) === tokenNumber(token),
    );
    add(
      'link.erc_to_cis',
      names ? 'pass' : 'fail',
      names
        ? `the document at the tokenURI (${how}) lists the CIS-8004 agent ${tokenNumber(token)} in ${ccdChainId(network.genesisHash)}:${network.registry.agentRegistry.index}.${network.registry.agentRegistry.subindex}`
        : `the document at the tokenURI (${how}) does not list this CIS-8004 agent`,
    );
    if (names && uri !== agent.record.agentUri)
      add(
        'link.erc_side_unpinned',
        'warn',
        'the tokenURI is not the CIS-8004 agent_uri, so its document is not hash-pinned on the Concordium chain and can change at any time',
      );
  }

  const required = checks.filter((c) => c.result !== 'warn' && c.result !== 'skip');
  report.ok = required.every((c) => c.result === 'pass') && report.erc.length > 0;
  return report;
}
