import { ContractAddress, tokenAddressToBase58 } from '@concordium/web-sdk';
import type { RegistryAddresses } from './types.js';

/**
 * The Base58Check CIS-2 token address of an agent's CIS-8004 NFT, from the registry and the token id. It is the badge string
 * of an agent card and the resource id of an owner attestation. It lives apart from the card module because the code that
 * decides and replays a verdict must not import the card module (card evidence is never an input to a verdict), and a token's
 * address is plain arithmetic on the registry and the id.
 */
export function badgeShort(registry: RegistryAddresses, tokenId: string): string {
  if (!/^[0-9a-f]{16}$/.test(tokenId)) throw new Error('a token id is 16 lowercase hex characters');
  return tokenAddressToBase58({
    contract: ContractAddress.create(
      BigInt(registry.agentRegistry.index),
      BigInt(registry.agentRegistry.subindex),
    ),
    id: tokenId,
  });
}
