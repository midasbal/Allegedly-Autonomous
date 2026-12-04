# Comparison with the hosted tools: counts only

Our own resolver (reading the registries through a node) was compared with the hosted Agent Registry tools on a sample of real keys and agents, on both networks, at the node's latest finalized block. The sample, and the per-agent answers, are not published: they list agents that belong to other people. Only counts are given here.

## Owner and agent lookups

- mainnet: 31 samples, 28 comparable, 3 not supported by our resolver; owner_of_key agree 28/28; agent_by_external_reference agree 28/28; bound on at least one side 27; drift 0
  - our owner statuses [["Active",27],["not bound",1]]
- testnet: 36 samples, 34 comparable, 2 not supported by our resolver; owner_of_key agree 34/34; agent_by_external_reference agree 34/34; bound on at least one side 13; drift 0
  - our owner statuses [["Active",12],["Revoked",1],["not bound",21]]

What "not supported" means: a key type or a namespace that our resolver refuses by design (it resolves secp256k1 keys of EVM chains); the hosted tools answer for them, and the answers were not compared.

## Badge checks (the hosted `check-badge` tool against our own card check)

Mainnet: 6 agents checked. Testnet: 3 agents checked. The issues each side reported, counted by kind (no agent is named):

- Mainnet, our card check:
  - 1 x the served card does not hash to the on-chain metadata_hash
  - 1 x the badge is in the legacy top-level form, not the extension form
  - 1 x the badge does not name a token address
- Mainnet, the hosted tool:
  - 3 x tokenAddress: ...
  - 2 x embedding: ...
  - 2 x verify: ...
  - 1 x metadata_hash: ...
  - 1 x contracts.cis8004: ...
  - 1 x contracts.cis8: ...
- Testnet, our card check:
  - 1 x the badge does not name a token address
- Testnet, the hosted tool:
  - 3 x tokenAddress: ...
  - 1 x embedding: ...
  - 1 x contracts.cis8004: ...
  - 1 x contracts.cis8: ...
  - 1 x verify: ...

The hosted requests that made these comparisons are counted in `hosted-requests.jsonl` (141 of a self-imposed limit of 200, at most one per second).
