// Writes the demo agent's card. It is a single JSON document that is at once an ERC-8004 registration file and an A2A v1.0
// Agent Card, with the Verified by Concordium badge in `capabilities.extensions` (the form docs.concordium.com defines).
// Every field is a true statement about this demo agent. Nothing is claimed that is not so: it has no A2A endpoint and no MCP
// endpoint, so it lists none; `registrations` is left EMPTY, because the agent is not registered in an ERC-8004 registry yet
// (a later stage does that), and the Concordium registration is already what the badge extension names.
//
//   tsx scripts/make-demo-card.ts <output file>
// Environment: AA_DEMO_TOKEN (the agent token id, 16 hex characters), AA_OWNER_ACCOUNT (the owner's public address).
import { writeFileSync } from 'node:fs';
import {
  BADGE_EXTENSION_URI,
  NETWORK_CONFIGS,
  TESTNET_REGISTRY,
  badgeCaip19,
  badgeShort,
  ccdChainId,
  contractCaip10,
  sha256Hex,
} from '@allegedly-autonomous/core';

const out = process.argv[2];
if (!out) throw new Error('usage: make-demo-card.ts <output file>');
const token = process.env['AA_DEMO_TOKEN'];
const owner = process.env['AA_OWNER_ACCOUNT'];
if (!token || !/^[0-9a-f]{16}$/.test(token))
  throw new Error('set AA_DEMO_TOKEN to the 16 hex character token id');
if (!owner) throw new Error('set AA_OWNER_ACCOUNT');

const genesis = NETWORK_CONFIGS.testnet.genesisHash;
const short = badgeShort(TESTNET_REGISTRY, token);
const card = {
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
  name: 'Allegedly Autonomous demo agent',
  description:
    'The demo paying agent of Allegedly Autonomous. It pays x402 resources on Base Sepolia from an EVM key. A seller that runs the Allegedly Autonomous gate resolves that key to this agent and to its Concordium owner before taking the payment, and keeps a receipt that anyone can replay. This is a testnet demo: the Concordium network is testnet and the payments are test USDC.',
  version: '0.1.0',
  supportedInterfaces: [],
  capabilities: {
    streaming: false,
    pushNotifications: false,
    extensions: [
      {
        uri: BADGE_EXTENSION_URI,
        description: 'Verified by Concordium badge: on-chain agent identity in a CIS-8004 registry',
        required: false,
        params: {
          tokenAddress: badgeCaip19(genesis, short),
          owner: { account: `${ccdChainId(genesis)}:${owner}` },
          contracts: {
            cis8004: contractCaip10(genesis, TESTNET_REGISTRY.agentRegistry),
            cis8: contractCaip10(genesis, TESTNET_REGISTRY.keyRegistry),
          },
          verify:
            'Resolve tokenAddress via CIS-8004 agent_of; confirm owner + status is Active + card SHA-256 equals metadata_hash.',
          verification: {
            service: 'Concordium Agent Registry',
            verifyUrl: `https://agent-registry-mcp.concordium.com/v1/badge-check/${short}`,
            mcp: 'https://agent-registry-mcp.concordium.com/mcp',
            docs: 'https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/concordium-badge.html',
          },
        },
      },
    ],
  },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [
    {
      id: 'pay-x402',
      name: 'Pay an x402 resource',
      description: 'Calls a paid HTTP resource and, when the seller answers 402, pays it on Base Sepolia.',
      tags: ['x402', 'payments', 'testnet'],
    },
  ],
  services: [],
  x402Support: true,
  active: true,
  registrations: [],
};
const text = `${JSON.stringify(card, null, 2)}\n`;
writeFileSync(out, text);
console.log(
  JSON.stringify({
    file: out,
    bytes: Buffer.byteLength(text),
    sha256: sha256Hex(new TextEncoder().encode(text)),
    badge: short,
    caip19: badgeCaip19(genesis, short),
  }),
);
