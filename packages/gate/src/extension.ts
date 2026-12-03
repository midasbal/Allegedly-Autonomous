import {
  ACCOUNTABILITY_EXTENSION_KEY,
  advertAsExtension,
  type AccountabilityAdvert,
} from '@allegedly-autonomous/core';

// The seller's side of accountability requirements as an x402 v2 extension (see core/src/accountability.ts).
//
// This is typed structurally, not against @x402/core: it has the shape of an x402 `ResourceServerExtension`, which a seller
// registers with `server.registerExtension(...)`, and it needs no dependency. It does three things and no more:
//   - it names the extension key;
//   - it says which fields of the advertisement are DYNAMIC (regenerated on each response and so left out of the client's echo
//     check). None is: the advertisement is the seller's own configuration, the same on every response, so every field is static
//     and an agent that echoes it back must echo it exactly;
//   - it supplies the declaration a route carries in its `extensions`.
// It has no hook. It never touches `accepts`, so it cannot change a payTo, an amount, a scheme or a network: x402 refuses any
// extension that tries, and this one does not try.

export interface AccountabilityServerExtension {
  key: typeof ACCOUNTABILITY_EXTENSION_KEY;
  dynamicInfoFields: string[];
}

export function accountabilityExtension(): AccountabilityServerExtension {
  return { key: ACCOUNTABILITY_EXTENSION_KEY, dynamicInfoFields: [] };
}

/** What a paid route declares in its `extensions` to advertise this policy. */
export function accountabilityDeclaration(advert: AccountabilityAdvert): Record<string, unknown> {
  return { [ACCOUNTABILITY_EXTENSION_KEY]: advertAsExtension(advert) };
}
