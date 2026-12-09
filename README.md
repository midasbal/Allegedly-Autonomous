<img width="1852" height="866" alt="autban" src="https://github.com/user-attachments/assets/735b68dc-3372-4611-a02c-cd475a994de3" />

# Allegedly Autonomous

**Autonomy, with a paper trail.**

An AI agent that pays from its own key is, on chain, just an address. Allegedly Autonomous recovers the key behind an x402 payment, looks it up in two Concordium contracts (the CIS-8 key registry and the CIS-8004 agent registry) at one finalized block, and writes the result down as a receipt that anyone can replay against the chain. If an active agent with a matching owner stands behind the key, the payment resolves to someone accountable. If the owner revokes the agent, the same key is refused, with a receipt that says why.

This is traceability plus evidence, not enforcement. It cannot unmask the owner, freeze funds or stop a payment by itself. A receipt records what was resolved at one finalized block. It is not proof that a payment settled.

[![Site: live on testnet](https://img.shields.io/badge/site-live%20on%20testnet-E8B931?labelColor=0D0D0B)](https://allegedly-autonomous.vercel.app/)
[![Concordium testnet](https://img.shields.io/badge/Concordium-testnet-ECE7DC?labelColor=0D0D0B)](https://ccdexplorer.io/testnet/transaction/4d999a9420dddce63c631500ba2581a8b1bfcb93132d6ca9b91c6272e3a86cc1)
[![Base Sepolia](https://img.shields.io/badge/Base-Sepolia-ECE7DC?labelColor=0D0D0B)](https://sepolia.basescan.org/tx/0xd63abdbb2567840a8667305950c727a64c6c4145a3a678a999964eb03fd6e25f)
[![Receipt v2 frozen 2026-12-04](https://img.shields.io/badge/receipt%20v2-frozen%202026--12--04-ECE7DC?labelColor=0D0D0B)](spec/receipt-v2-history.md)
[![Tests: 3,347 passed, 7 skipped](https://img.shields.io/badge/tests-3%2C347%20passed%2C%207%20skipped-8FB98B?labelColor=0D0D0B)](evidence/test-runs/summary.md)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-ECE7DC?labelColor=0D0D0B)](LICENSE)

**Status:** live on Concordium testnet, with payments on Base Sepolia. The two registries are the CIS-8 key registry `12801` and the CIS-8004 agent registry `12802`. Receipt format version 2 has been frozen since 2026-12-04. The testnet identity is self-asserted: the testnet identity provider checks no document, so an owner on testnet says nothing about a real person. See [What a receipt proves, and what it does not](#what-a-receipt-proves-and-what-it-does-not).

<p align="center">
<a href="https://allegedly-autonomous.vercel.app/app">Live app</a> ·
<a href="https://allegedly-autonomous.vercel.app/app/verify">Verifier</a> ·
<a href="https://allegedly-autonomous.vercel.app/docs">Docs</a> ·
<a href="https://youtu.be/iCx7Hz7HF-Q">Demo video</a> ·
<a href="evidence/README.md">Evidence</a> ·
<a href="spec/threat-model.md">Threat model</a> ·
<a href="spec/">Spec</a>
</p>

**Contents:** [For reviewers](#for-reviewers) · [The problem](#the-problem) · [How it works: the live run of 9 December 2026](#how-it-works-the-live-run-of-9-december-2026) · [What a receipt proves, and what it does not](#what-a-receipt-proves-and-what-it-does-not) · [Verify it yourself](#verify-it-yourself) · [Architecture](#architecture) · [The numbers](#the-numbers) · [Evidence, the threat model and the known limits](#evidence-the-threat-model-and-the-known-limits) · [Build from source and run locally](#build-from-source-and-run-locally) · [Repository layout](#repository-layout) · [Reference](#reference) · [Hackathon rules and disclosure](#hackathon-rules-and-disclosure)

## For reviewers

**In three lines.**

- **What it is:** a way to tie an AI agent's payment key to an owner on Concordium, so that a payment made with that key resolves to an accountable owner, and each resolution is kept as a receipt that anyone can replay from the chain.
- **What is live:** the case-file app, the in-browser verifier and the docs on the site linked above; the two registries on Concordium testnet; a public service that sponsors the owner's Concordium fees and gates one paid route; and a recorded live run of 9 December 2026 with real wallets.
- **What to run first:** one command replays the live run's payment receipt against Concordium testnet and Base Sepolia (below). It reads the chain and sends nothing.

### At a glance

| What                    | Value                                                                                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Built for               | The Concordium Trusted Agents Hackathon (December 2026)                                                                                                                         |
| Chains                  | Concordium testnet (owners, registries, anchors) and Base Sepolia (USDC payments)                                                                                               |
| Registries              | CIS-8 key registry `12801,0` and CIS-8004 agent registry `12802,0` on testnet; `10081` and `10082` on mainnet, read only                                                        |
| Trusted modules         | `3236c12f…` (CIS-8) and `0e574737…` (CIS-8004): a registry running any other module is refused                                                                                  |
| Receipt                 | Version 2, frozen 2026-12-04, schema SHA-256 `7abd89cf67f03fe049424566531003437f5f4dd94d8b05604d44d3dd304bbbcc`, 33 test vectors, 20 verdict reasons                            |
| Payments                | x402 `exact` scheme: an EIP-3009 USDC authorization on Base Sepolia (0.001 USDC per paid call), and a native Concordium rail                                                    |
| Mainnet                 | The app and demo run on Concordium testnet. The verifier can read the registries on mainnet, but this project sends no mainnet transactions, and binding on mainnet is refused. |
| Languages               | TypeScript (Node 22 or newer, a pnpm workspace); Python verifiers that use only the standard library                                                                            |
| Entry points            | `pnpm allegedly <command>` (12 commands), an MCP server (6 tools), the libraries `@allegedly-autonomous/core`, `binding` and `gate`, and the site in `apps/web`                 |
| The final full test run | 3,354 tests on 2026-12-09: 3,347 passed, 0 failed, 7 skipped (opt-in live-network tests), 147 test files                                                                        |
| Licence                 | MIT                                                                                                                                                                             |

### What is live, and where

| What               | Where                                                                                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The case-file app  | [allegedly-autonomous.vercel.app/app](https://allegedly-autonomous.vercel.app/app): the whole lifecycle in eight steps with your own wallets, on testnet                     |
| The verifier       | [allegedly-autonomous.vercel.app/app/verify](https://allegedly-autonomous.vercel.app/app/verify): replay a receipt in the browser, from a Concordium node                    |
| The docs           | [allegedly-autonomous.vercel.app/docs](https://allegedly-autonomous.vercel.app/docs): 18 pages, from "Try it" to the threat model                                            |
| The public service | One service behind the site (a seller with its gate, a facilitator and a fee sponsor). The browser reaches it only through the site's own forwarder; its code is `apps/demo` |
| The registries     | Concordium testnet contracts `12801` and `12802`, read by every receipt                                                                                                      |
| The recorded run   | [`evidence/live-run-2026-12-09/`](evidence/live-run-2026-12-09/README.md): two receipts and three Concordium transactions plus a Base Sepolia settlement, from the live site |

That the site and the service are up is the author's statement; what the repository can prove about them is the recorded run and the files below.

### Check a receipt in one command

You need Node 22 or newer. This reads a public Concordium testnet node and Base Sepolia, read only, and sends nothing.

```
corepack enable
pnpm install --frozen-lockfile
pnpm build
pnpm allegedly replay evidence/live-run-2026-12-09/live-payment-receipt.json --evm-rpc https://sepolia.base.org
```

The output below is the recorded one (`evidence/live-run-2026-12-09/live-payment-replay-online.txt`), shortened where marked:

```
receipt 4777cac78b25fc89c2d24f0bcdfe5360c55a28a2d52e77b261947db7391d1142
  PASS  receipt.id                                             id matches the canonical body
  PASS  policy.hash                                            policy hash matches
  PASS  payment.snapshot                                       the recorded payment reproduces, including the EIP-712 digest
  PASS  payment.signer                                         the recovered key and address match
  PASS  payment.verdict                                        the payment-level outcome reproduces
  PASS  chain.registry                                         the receipt reads the registry contracts this verifier trusts
  PASS  chain.genesis                                          genesis hash and network id match
  PASS  chain.block                                            the block is finalized and its height and slot time match
...
  PASS  verdict.reevaluated                                    the verdict, pin result, decoded fields and matched namespace reproduce from the recorded bytes; the mandate is absent
  PASS  recorder.signature                                     signed by 0xde14d2E731dD2a0d06270dC89D7280be0C9eA1d6
  PASS  recorder.accountable                                   the recorder key is bound to an active agent (token 5d06000000000000) owned by 3aazMFk2EmNPwzjhPtwKB4vzdAPCD1ygFYpaetn7RQB1z8ohFs at block height 51885182, under eip155
  PASS  settlement                                             the token emitted AuthorizationUsed for this authorizer and nonce
result: PASS
```

That run is 35 passes and 1 skip (`chain.nodes`, which is informational), 0 warnings, 0 failures. The same replay runs in your browser at [`/app/verify`](https://allegedly-autonomous.vercel.app/app/verify).

### Claims and where to check them

| Claim                                                                                                                               | Where to check it                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A payment resolves to an owner only when an Active key and an Active agent of the same owner stand behind it at one finalized block | Threat model invariant 1 in [`spec/threat-model.md`](spec/threat-model.md); `packages/core/test/decide-v2.test.ts` and `packages/core/test/fuzz/decide.fuzz.test.ts`; the live payment receipt [`evidence/live-run-2026-12-09/live-payment-receipt.json`](evidence/live-run-2026-12-09/live-payment-receipt.json), replayed by the command above                                                              |
| The same key is refused once its owner revokes the agent                                                                            | [`evidence/live-run-2026-12-09/live-refusal-receipt.json`](evidence/live-run-2026-12-09/live-refusal-receipt.json) (verdict `key_bound_no_active_agent`); the revoke is Concordium transaction [`1abc187c…`](https://ccdexplorer.io/testnet/transaction/1abc187c8010a68a6dfbb6772908e1e779b887312d9b6d7cef95448049f9a525); the replay output is `evidence/live-run-2026-12-09/live-refusal-replay-online.txt` |
| Each receipt id is the SHA-256 of its canonical body, and the recorder signed it                                                    | `evidence/live-run-2026-12-09/live-offline-verify.txt` (no chain read); [`spec/receipt-v2.schema.json`](spec/receipt-v2.schema.json); `packages/core/test/evidence.test.ts`, which recomputes every id and checks every signature of the 143 receipts in `evidence/`                                                                                                                                          |
| A receipt can be replayed from the chain without trusting the seller                                                                | `pnpm allegedly replay <receipt.json>`; the [Verifying a receipt](https://allegedly-autonomous.vercel.app/docs/verifying-a-receipt) docs page; the recorded outputs `evidence/live-run-2026-12-09/live-payment-replay-online.txt` and `live-refusal-replay-online.txt`                                                                                                                                        |
| The settlement the payment receipt names is a real Base Sepolia transaction                                                         | [`0xd63abdbb…`](https://sepolia.basescan.org/tx/0xd63abdbb2567840a8667305950c727a64c6c4145a3a678a999964eb03fd6e25f), and the replay check `settlement`, which passes                                                                                                                                                                                                                                          |
| The owner's key binding and the agent registration are Concordium transactions                                                      | [`4d999a94…`](https://ccdexplorer.io/testnet/transaction/4d999a9420dddce63c631500ba2581a8b1bfcb93132d6ca9b91c6272e3a86cc1) (`CIS-8.registerExternalKey`) and [`3999cb08…`](https://ccdexplorer.io/testnet/transaction/3999cb085b012791126f57584ea79377360aa4d2c5031b7bbb560e08ecfca81b) (`CIS-8004.register`)                                                                                                 |
| Receipt version 2 is frozen                                                                                                         | [`spec/receipt-v2.schema.sha256`](spec/receipt-v2.schema.sha256), [`spec/receipt-v2-history.md`](spec/receipt-v2-history.md); `packages/core/test/schema-freeze.test.ts` fails if the schema changes                                                                                                                                                                                                          |
| An independent implementation agrees with the TypeScript one                                                                        | `python3 -I spec/verify_vectors.py spec/vectors/receipt-v2.vectors.json` (standard library only); recorded in `evidence/verifiers/python-receipt-v2.txt`                                                                                                                                                                                                                                                      |
| A registry that runs a module outside the trusted set is refused                                                                    | Invariant 5 in the threat model; `packages/core/test/modules.test.ts`; `evidence/module-trust-and-failover/`                                                                                                                                                                                                                                                                                                  |
| A key can move to a new key with the same owner, with no moment when both are accepted                                              | `evidence/key-rotation/`; the threat model                                                                                                                                                                                                                                                                                                                                                                    |
| The seller's receipt log is anchored on Concordium, and a missing receipt is detected                                               | `evidence/receipt-log-and-bundles/` (`log-verify-online.txt`, `audit-copy-omitted-receipt-2.txt`, `bundle-verify-tampered.txt`)                                                                                                                                                                                                                                                                               |
| The native Concordium rail works with a sponsored transaction                                                                       | `evidence/native-rail/`                                                                                                                                                                                                                                                                                                                                                                                       |
| The mainnet registries are only read, and binding on mainnet is refused                                                             | `packages/core/src/networks.ts` (the mainnet registries), `packages/cli/src/commands/bind.ts` (the refusal), `evidence/mainnet-and-conformance/`                                                                                                                                                                                                                                                              |
| Each guard is checked by removing it and watching tests fail                                                                        | `evidence/mutations/index.md` (68 records)                                                                                                                                                                                                                                                                                                                                                                    |
| The test counts                                                                                                                     | [`evidence/test-runs/summary.md`](evidence/test-runs/summary.md), the row `full suite (final)` of 2026-12-09                                                                                                                                                                                                                                                                                                  |
| No key or secret value is committed                                                                                                 | [`.env.example`](.env.example) holds names only (a test pins it); [`scripts/secrets-sweep.mjs`](scripts/secrets-sweep.mjs) is the sweep the author ran over the working tree and the full git history on 2026-12-09 (no private value found: the author's statement, in the disclosure below)                                                                                                                 |

## The problem

An agent that pays with x402 signs a payment authorization with an EVM key. The seller sees an address and a signature. Nothing says who stands behind the key: whether a person or an organisation controls the agent, whether anyone can be asked about it, or whether the same party is behind a hundred other keys. Today that is a matter of trust in the agent's operator, and a seller has nothing to check.

Concordium has the other half. Its accounts are backed by an identity, and its smart contracts can hold a public registry. So the owner is a **Concordium account**, and the link between that owner and the agent's Base key is recorded on Concordium, where a seller (or anyone) can read it without asking the agent. A payment on Base is resolved against that record, at one finalized Concordium block, and the answer is kept as a receipt.

Two limits shape the claim, and the rest of this page repeats them: on testnet the identity provider checks no document, so "identity-backed owner" describes the mechanism and says nothing about a real person; and a receipt says what the registries showed at one block, not that money moved.

### What lives on Concordium

| Contract (testnet)                 | What it holds                                                                                                                                                                                | Written by                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| CIS-8 key registry, `12801,0`      | A key, named by its type, namespace (`eip155:84532` for Base Sepolia) and public key, with the Concordium account that owns it and whether the binding is active                             | The owner, with a proof the agent's key signed |
| CIS-8004 agent registry, `12802,0` | An agent: its owner, whether it is active or revoked, the key it points at (an external reference), and optional metadata (an owner mandate, an attestation anchor, a card address and hash) | The owner                                      |
| Receipt-log anchors                | The head of a seller's hash-chained receipt log, in one register-data transaction of 81 bytes                                                                                                | The seller, from its own account               |

Every read is a contract call on a finalized block, so the receipt can name the block and a verifier can make the same calls. See the [Registries and addresses](https://allegedly-autonomous.vercel.app/docs/registries-and-addresses) docs page for the module references, the genesis hashes and the namespaces.

## How it works: the live run of 9 December 2026

This is the first complete manual run on the live site, between about 15:20 and 15:30 UTC, with real wallets (the Concordium Wallet for Web and MetaMask) against the public service. Every step of the app passed. The two receipts it produced are kept unchanged, byte for byte, in [`evidence/live-run-2026-12-09/`](evidence/live-run-2026-12-09/README.md), and they are the verifier's samples S5 and S6. The steps are the app's own, A to H.

The owner is the Concordium account `3KQ3JmhB4dHvroZDZX62qLLkJZxeJwaHUSdjeRGM7JyNHByfhw`. The agent's key is the MetaMask account `0xEF15cc007C244B208892BbDf3c898e1844EdDF1e`.

| Step | The app says                     | What happened                                                                                                                                                                                                                                                                                          | Proof                                                                                                                                                                                                                                                                  |
| ---- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A    | Connect both wallets             | The owner's Concordium account and the agent's MetaMask account are connected. No key leaves a wallet: the page only asks each wallet to sign.                                                                                                                                                         | None needed: nothing is sent.                                                                                                                                                                                                                                          |
| B    | Sign the binding proof           | MetaMask signs two messages with the agent's key: one that reveals its public key, and the binding proof, which names the owner account, the key registry and the chain `eip155:84532`. The page checks the proof before anything is sent.                                                             | The proof format and its checker: `spec/binding-proof-v2.schema.json`, `packages/binding`.                                                                                                                                                                             |
| C    | Bind the key, register the agent | Two sponsored transactions put the key and the agent on Concordium testnet. For each, the owner's wallet signs a request, then approves the transaction. The sponsor pays the fees.                                                                                                                    | Bind: [`4d999a94…`](https://ccdexplorer.io/testnet/transaction/4d999a9420dddce63c631500ba2581a8b1bfcb93132d6ca9b91c6272e3a86cc1). Register: [`3999cb08…`](https://ccdexplorer.io/testnet/transaction/3999cb085b012791126f57584ea79377360aa4d2c5031b7bbb560e08ecfca81b) |
| D    | Check the seller                 | The seller says who stands behind its address. The page resolves that claim against the registries from the browser, so it does not rely on the seller's word.                                                                                                                                         | The payee check: the [Public service API](https://allegedly-autonomous.vercel.app/docs/public-service-api) docs page.                                                                                                                                                  |
| E    | Pay 0.001 USDC                   | MetaMask signs an EIP-3009 authorization. The seller's gate resolves the key to the owner and accepts; the facilitator settles on Base Sepolia and pays the gas. Receipt `4777cac7…`, verdict `accept`, reason `accountable`, read at finalized block 51885182 (2026-12-09T15:23:52.361Z).             | Settlement [`0xd63abdbb…`](https://sepolia.basescan.org/tx/0xd63abdbb2567840a8667305950c727a64c6c4145a3a678a999964eb03fd6e25f); receipt [`live-payment-receipt.json`](evidence/live-run-2026-12-09/live-payment-receipt.json)                                          |
| F    | Replay the receipt               | The browser makes every chain read the receipt recorded again, from a Concordium node, and compares the bytes: 35 checks pass and 1 is informational.                                                                                                                                                  | [`live-payment-replay-online.txt`](evidence/live-run-2026-12-09/live-payment-replay-online.txt)                                                                                                                                                                        |
| G    | Revoke the agent                 | The owner ends the agent with one more sponsored transaction.                                                                                                                                                                                                                                          | Revoke: [`1abc187c…`](https://ccdexplorer.io/testnet/transaction/1abc187c8010a68a6dfbb6772908e1e779b887312d9b6d7cef95448049f9a525)                                                                                                                                     |
| H    | Pay again, be refused            | The same key pays the same seller. Once the revocation is visible at a finalized block, the key resolves to no active agent and the seller refuses it. Receipt `655f0d33…`, verdict `refuse`, reason `key_bound_no_active_agent`, finalized block 51885280 (2026-12-09T15:27:08.361Z). No money moved. | [`live-refusal-receipt.json`](evidence/live-run-2026-12-09/live-refusal-receipt.json), [`live-refusal-replay-online.txt`](evidence/live-run-2026-12-09/live-refusal-replay-online.txt)                                                                                 |

All three Concordium transactions were read back from a testnet node for the evidence folder: each is finalized, each is an account transaction of the type update from the owner account, and each names its entrypoint. The refusal receipt has no settlement: the seller refused before any settlement was attempted, so no Base Sepolia transaction belongs to it. The full receipt ids are `4777cac78b25fc89c2d24f0bcdfe5360c55a28a2d52e77b261947db7391d1142` (payment) and `655f0d33d6672ee33ed0525486bef2ee399bbf271c8468498593681d044e826f` (refusal), both signed by the recorder `0xde14d2E731dD2a0d06270dC89D7280be0C9eA1d6`.

The first online replay of the refusal receipt had one failed check, `recorder.accountable`: the public node did not answer within the verifier's 5 second limit. That is a network failure, not a finding about the receipt. It is kept as it was in [`live-refusal-replay-online-first-attempt-node-timeout.txt`](evidence/live-run-2026-12-09/live-refusal-replay-online-first-attempt-node-timeout.txt), and the replay was run again.

### Binding the key (steps B and C)

```mermaid
sequenceDiagram
    participant Owner as Owner wallet
    participant Agent as Agent key in MetaMask
    participant App as The app
    participant Sponsor as Fee sponsor
    participant Node as Concordium node
    Agent->>App: signs a binding proof that names the owner account
    App->>App: checks the proof before anything is sent
    App->>Sponsor: asks to sponsor the unsigned bind transaction
    Sponsor-->>App: a message to sign, bound to that account and transaction
    Owner->>App: signs the message, which proves control of the account
    App->>Sponsor: signature and transaction
    Sponsor-->>App: the transaction with the sponsor signature on it
    Owner->>Node: the wallet adds its signature and submits
    Node-->>App: CIS-8 registerExternalKey finalized
    Note over App,Node: the same steps register the agent in CIS-8004
```

### A gated payment (steps D, E and F)

```mermaid
sequenceDiagram
    participant Agent as Agent
    participant Seller as Seller and gate
    participant Node as Concordium node
    participant Fac as Facilitator
    participant Base as Base Sepolia
    Agent->>Seller: paid request with a signed USDC authorization
    Seller->>Seller: recover the public key of the signer
    Seller->>Node: read both registries at one finalized block
    Node-->>Seller: key owner and agent status
    Seller->>Seller: decide, write the receipt, sign it
    Seller->>Fac: verify and settle, only if accepted
    Fac->>Base: submit the transfer
    Base-->>Fac: settled
    Seller-->>Agent: the response, with the receipt id in X-Allegedly-Receipt
    Seller->>Seller: attach the settlement to the receipt
    Note over Agent,Node: anyone can later replay the reads of the receipt at the same block
```

### Revoke, then refusal (steps G and H)

```mermaid
sequenceDiagram
    participant Owner as Owner wallet
    participant Sponsor as Fee sponsor
    participant Node as Concordium node
    participant Agent as Agent
    participant Seller as Seller and gate
    Owner->>Sponsor: asks to revoke the agent
    Sponsor-->>Owner: the revoke transaction, co-signed by the sponsor
    Owner->>Node: the wallet submits the revoke
    Node-->>Owner: finalized
    Agent->>Seller: pays again with the same key
    Seller->>Node: read both registries at the latest finalized block
    Node-->>Seller: key bound, no active agent
    Seller-->>Agent: 402, refused with key_bound_no_active_agent
    Seller->>Seller: sign the refusal receipt, with no settlement
```

## What a receipt proves, and what it does not

A receipt is a resolution record: at one finalized Concordium block, the key that signed an x402 authorization was or was not bound to an active registered agent with a matching owner. The threat model (`spec/threat-model.md`) lists the assets, the actors, 67 numbered invariants with the tests that enforce each, and the limits. The short version:

| You can rely on                                                        | Because                                                                                                                                                                | Checked by                                                                      | It does not give you                                                                                              |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| An accepted payment had an Active key and an Active agent of one owner | The resolver accepts only on such a pair, read at one finalized block, with every read at the same block hash                                                          | Invariants 1 and 2; `allegedly replay`                                          | A stolen key is accepted as the agent until the owner revokes it                                                  |
| The verdict can be derived again by anyone                             | The id is the SHA-256 of the RFC 8785 canonical body; every contract read is recorded and replayed byte for byte; the verdict is a pure function of the recorded bytes | `allegedly replay`, the Python verifiers, `packages/core/test/evidence.test.ts` | That the registries a receipt names are the right ones: a replay agrees with them, and that is all it says        |
| The recorder signed this receipt                                       | An EIP-191 signature over the id; the recorder's own key is looked up in the registries (`recorder.accountable`)                                                       | `evidence/live-run-2026-12-09/live-offline-verify.txt`                          | A signature does not make a false verdict true: the replay must still agree with the chain                        |
| A key bound to two owners is refused, not guessed                      | If two accepted namespaces hold key records of different owners and one is Active, the verdict is `binding_conflict`                                                   | Invariant 3                                                                     | Whoever holds a key can force `binding_conflict` refusals by binding it to their own account in another namespace |
| An upgraded registry module is not trusted silently                    | The gate reads the module reference of each registry first and refuses a module outside the trusted set                                                                | Invariant 5; `allegedly modules`                                                | The trusted set is local, unsigned configuration                                                                  |
| **Not claimed:** that the payment settled                              | Settlement is an unsigned addendum next to the signed body; a replay with an EVM node checks that the named transaction used the same authorization                    | The `settlement` check of a replay                                              | A receipt is not proof of payment. Think witness statement, not bank statement.                                   |
| **Not claimed:** who the owner is                                      | On testnet the identity provider issues an identity from a form of made-up attributes                                                                                  | The testnet notes in the threat model                                           | "Identity-backed owner" says nothing about a real person on testnet                                               |
| **Not claimed:** enforcement                                           | A gate that refuses only stops its own seller from accepting                                                                                                           | The threat model, section 1                                                     | It cannot unmask the owner, freeze funds or stop a payment by itself. Think smoke detector, not fire brigade.     |

## Verify it yourself

Three ways, from the least to the most setup. None needs to trust this repository's author or the service.

### 1. In the browser

Open [`/app/verify`](https://allegedly-autonomous.vercel.app/app/verify). Paste a receipt or a dispute bundle, load a receipt by its id (`/app/verify?receipt=<id>`), or pick one of the samples (S5 and S6 are the live run's two receipts). The replay runs in your browser against a Concordium node and lists every check it makes, with a plain line for each warning and skip. It shows the receipt as a card with only what the receipt holds, and it says "not replayed yet" until a replay has been made.

### 2. On the command line

Build first (`pnpm build`), then from the repository root:

```
pnpm allegedly replay evidence/live-run-2026-12-09/live-payment-receipt.json --evm-rpc https://sepolia.base.org
pnpm allegedly replay evidence/live-run-2026-12-09/live-refusal-receipt.json
pnpm allegedly bundle verify evidence/receipt-log-and-bundles/bundle-9806.json
pnpm allegedly log verify evidence/receipt-log-and-bundles/data/receipts/receipt-log.jsonl --anchors evidence/receipt-log-and-bundles/data/receipts/log-anchors.jsonl --online
python3 -I spec/verify_vectors.py spec/vectors/receipt-v2.vectors.json
```

A bundle is a dispute case file: the receipts of one relationship, the log segment that covers them with its anchors, and the paying agent's own log, in a manifest signed by the recorder. Offline it checks that the bundle is self-consistent, and the output says plainly that this is not the chain (`bundle-verify-offline.txt`):

```
  PASS  bundle.shape        the bundle has the form of a bundle
  PASS  manifest.signature  the manifest is signed by 0xde14d2E731dD2a0d06270dC89D7280be0C9eA1d6, the recorder it names
  PASS  parts.hashes        all 10 parts are the parts the manifest hashes, and nothing else is in the bundle
  PASS  receipts            7 receipts: each is what its id says, is signed by its recorder, is safe to publish and is of the relationship
```

The same bundle with one character of one receipt changed fails, and names the receipt (`bundle-verify-tampered.txt`):

```
  FAIL  parts.hashes        receipt/c9e0bddfb42fff18ad3f60b44cc02fe927336b8084d3e74b87580f4d050e4e5e: its SHA-256 is not the one in the manifest
  FAIL  receipts            receipt/c9e0bddfb42fff18ad3f60b44cc02fe927336b8084d3e74b87580f4d050e4e5e: its id is not the hash of its body
```

The recorded anchored-log check reads the anchor transactions from the chain (`log-verify-online.txt`):

```
  PASS  log.chain        10 entries form an unbroken chain from the first prev (64 zeros) to seq 10, head 6f7132e82c9b9bf674d7aa8438246dd59a43012b93463e121fcb63ac94d69ac3
  PASS  anchors.offline  2 anchors: each head is the hash of the log's entry at its seq
  PASS  anchors.online   2 anchor transactions are finalized, sent by the seller account they name, and carry exactly the claimed seq and head
```

The [Command line verifier](https://allegedly-autonomous.vercel.app/docs/command-line-verifier) docs page has the exit codes of every command, as the code has them.

### 3. From an AI agent: the MCP server

`packages/mcp` is a read-only Model Context Protocol server over stdio. It holds no key, signs nothing, sends no transaction and writes no file.

| Tool              | Gives                                                                              |
| ----------------- | ---------------------------------------------------------------------------------- |
| `resolve_payment` | The verdict and an unsigned version 2 receipt for an x402 payment                  |
| `replay_receipt`  | The replay report, every check                                                     |
| `key_status`      | A key's status under every accepted namespace, with the module check               |
| `check_payee`     | Whether the address a seller asks to be paid at belongs to an accountable agent    |
| `check_card`      | The card evidence for a CIS-8004 agent: the hash against the pinned one, the badge |
| `verify_bundle`   | The verification report of a dispute bundle (offline means self-consistent only)   |

Build with `pnpm build`, then add it to an MCP client:

```json
{
  "mcpServers": {
    "allegedly-autonomous": {
      "command": "node",
      "args": ["/absolute/path/to/allegedly-autonomous/packages/mcp/dist/bin.js"],
      "env": {}
    }
  }
}
```

In Claude Code: `claude mcp add allegedly-autonomous -- node /absolute/path/to/allegedly-autonomous/packages/mcp/dist/bin.js`. Text written by someone else (card fields, URIs, labels) is returned only inside a marked, capped, cleaned `untrusted` field; see the [MCP server](https://allegedly-autonomous.vercel.app/docs/mcp-server) docs page and the reference below. One difference from the command line: `verify_bundle` with `online` replays every receipt and reads every anchor, but does not check settlements against Base Sepolia, and the command line does when it is given an EVM endpoint.

## Architecture

The same drawing, with the same labels, is on the [Architecture](https://allegedly-autonomous.vercel.app/docs/architecture) docs page (hover a box there for what it does).

```mermaid
flowchart LR
    subgraph Browser["Your browser"]
        W1["Concordium wallet"]
        App["The app and the verifier"]
        W2["MetaMask, the agent key"]
    end
    subgraph Vercel["Vercel: this site"]
        Pages["Pages, Next.js"]
        Relay["Node relay"]
        Fwd["Forwarder, /api/aa"]
    end
    subgraph Railway["Railway: the public service"]
        Seller["Seller and gate"]
        Fac["Facilitator, loopback only"]
        Spon["Owner sponsor"]
    end
    subgraph CCD["Concordium testnet"]
        Node["Public node"]
        Reg["CIS-8 12801 and CIS-8004 12802"]
    end
    subgraph Base["Base Sepolia"]
        USDC["USDC"]
    end
    W1 -->|"sign and submit"| App
    W2 -->|"sign the key's part"| App
    App -->|"read-only reads"| Node
    App -->|"reads, when blocked"| Relay
    Relay --> Node
    App -->|"calls to the service"| Fwd
    Fwd --> Seller
    Fwd --> Spon
    Seller -->|"reads both registries"| Node
    Spon -->|"reads, signs the sponsor part"| Node
    Seller -->|"verify and settle"| Fac
    Fac -->|"settlement"| USDC
    Node --- Reg
```

The browser calls only the site's own `/api/aa/...`, which passes seven named calls to the service with a shared secret the browser never sees. Reads of the chain go straight from the browser to the public node, through a same-origin relay when a direct read is blocked. Everything the service writes is a signed receipt; nothing it holds is an owner key or an agent key.

## The numbers

Read from [`apps/web/src/lib/docs/facts.generated.json`](apps/web/src/lib/docs/facts.generated.json), the snapshot of the repository's own files that the docs and the landing page also use. A test (`apps/web/test/readme.test.ts`) fails if a number here differs from it.

| What                                           | Number                                                                              | Source                                                           |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Tests in the final full run, 2026-12-09        | 3,354: 3,347 passed, 0 failed, 7 skipped, in 147 test files                         | [`evidence/test-runs/summary.md`](evidence/test-runs/summary.md) |
| Receipts in `evidence/`                        | 143, each replayed offline by a test (18 of them in formats from before the freeze) | `packages/core/test/evidence.test.ts`                            |
| Recorded transactions                          | 51: 17 on Base Sepolia, 34 on Concordium testnet                                    | [`evidence/README.md`](evidence/README.md)                       |
| Files in the evidence folder                   | 425, each in the manifest with its SHA-256                                          | [`evidence/manifest.json`](evidence/manifest.json)               |
| Checks in a replay of the live payment receipt | 36: 35 pass, 1 skip                                                                 | `evidence/live-run-2026-12-09/live-payment-replay-online.txt`    |
| Numbered invariants in the threat model        | 67, over 21 actors                                                                  | [`spec/threat-model.md`](spec/threat-model.md)                   |
| Test vectors of receipt version 2              | 33                                                                                  | `spec/vectors/receipt-v2.vectors.json`                           |
| Commands of the command line tool              | 12                                                                                  | `packages/cli`                                                   |
| Tools of the MCP server                        | 6                                                                                   | `packages/mcp`                                                   |

The seven skipped tests are the opt-in live-network ones (`apps/demo/test/bind-live.test.ts`, `apps/demo/test/live.test.ts`, two in `packages/core/test/chain.test.ts` and one in `packages/core/test/live-gate-receipts.test.ts`). The recorded runs are the final run and the earlier ones in `evidence/test-runs/summary.md`.

## Evidence, the threat model and the known limits

### The evidence folder

Everything the system did on the live testnets is a file under [`evidence/`](evidence/README.md), with an index of claims and transactions. Every file is listed in `manifest.json` with its size and SHA-256, and a test checks that they match. Receipts, receipt stores, logs and bundles are the real files of the runs, byte for byte; command outputs are text the tools printed, not edited. Everything ran on testnet.

| Folder                       | What it holds                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| `live-run-2026-12-09/`       | The live run of this README: two receipts, their replays, the transactions                    |
| `key-binding/`               | Binding a key under a CAIP-2 namespace, the conflict refusal, a paid request                  |
| `module-trust-and-failover/` | An untrusted-module refusal and record, failover, the cross-check, module references, latency |
| `mandates/`                  | The owner mandate: within and above the maximum, payee, expiry and clearing                   |
| `key-rotation/`              | A three-transaction key rotation with continuity                                              |
| `displacement/`              | The displacement takeover and the pin check                                                   |
| `agent-card/`                | The agent card and its badge                                                                  |
| `payee-and-preflight/`       | The accountability extension and the agent's preflight                                        |
| `attestation/`               | The owner attribute attestation                                                               |
| `native-rail/`               | The native Concordium rail, the payee check and the owner sponsor                             |
| `receipt-log-and-bundles/`   | The receipt log, its anchors and dispute bundles                                              |
| `erc8004-link/`              | The link between a CIS-8004 agent and an ERC-8004 agent                                       |
| `mainnet-and-conformance/`   | Mainnet reads and the comparison with hosted tools, as counts                                 |
| `foundations/`               | The first investigation: its findings and its transactions                                    |
| `mutations/`                 | The mutation checks: each guard removed in turn, and the tests that guard it failing          |
| `test-runs/`                 | The counts of the full-suite and fuzz runs                                                    |
| `verifiers/`                 | The independent Python verifiers, which agree with the TypeScript on every vector             |

What is not published, and why, is in `evidence/README.md`: the raw test-runner reports (they hold the machine's absolute paths), the per-agent answers of a comparison that list other people's agents, secrets-sweep output, key files, seeds and identity objects. No hashed artifact was edited to remove anything.

### The threat model, in short

[`spec/threat-model.md`](spec/threat-model.md) is the document the rest of the project answers to. It names five assets (what a receipt claims, the owner binding, the seller's funds, the gas account, the recorder key), 21 actors (a thief holding the agent's key, a malicious seller, a malicious recorder, a lying node, a network attacker, the registry admin, a malicious facilitator, a stranger flooding the gate, a sponsor that pays an owner's fees, a dispute bundle, the MCP server, and others), 67 invariants, how each was checked (tests, a mutation check, live runs), and the honest limits. Each claim in it is tagged with how it is known: a test, a live run, an investigation, or only inferred. A revision on 2026-12-09 corrected it to the code and lists what changed. The docs have a [Threat model](https://allegedly-autonomous.vercel.app/docs/threat-model) page and a [Safety and limits](https://allegedly-autonomous.vercel.app/docs/safety-and-limits) page.

### Limits to know about

- **Only ordinary EVM keys.** Payments signed by an ordinary EVM key (EIP-3009) can be resolved. Permit2 and smart-contract-wallet signatures (ERC-1271, ERC-6492) are refused as unsupported.
- **A stolen key stays accountable until revoked.** Revocation shows on the next read of a finalized block.
- **The testnet identity is self-asserted.** An owner on testnet says nothing about a real person.
- **Mainnet is read only.** The app and demo run on Concordium testnet. The verifier can read the registries on mainnet, but this project sends no mainnet transactions, and binding on mainnet is refused.
- **18 of the 143 receipts are in older formats.** They were recorded before receipt version 2 was frozen on 2026-12-04, and a test lists each one and why it is not in the frozen form (`packages/core/test/evidence.test.ts`).
- **The sponsor's limits are the service's, and the code's defaults are only defaults.** The public service sponsors a limited number of Concordium transactions a day, for each account, for each client address and in all. The code's defaults are 6, 12 and 90 a rolling day; a deployment sets its own with environment variables, and the running service reports its own in `GET /sponsor/info`, which the app and the docs read.
- **The node relay's limit is per instance, best effort.** Its token buckets live in the memory of one serverless instance, so it bounds a script that hammers one instance and gives no global guarantee. Its allow-list, body cap and timeout hold on every instance.
- **A stranger can name another account at the sponsor's challenge step.** The proof of control of the account comes at the next step, so anyone can use up another account's request rate and its open challenges for a minute or two. It takes no daily slot, signs nothing and costs the sponsor nothing, and it is not prevented.
- **The sponsor's report is matched on what the node says.** `POST /sponsor/report` settles a reservation only for a contract update of the reserved account, sponsored by this service, that used the reserved nonce and has not settled another reservation. It does not compare the transaction's own nonce, expiry or hash, which the node does not give and the service cannot compute.
- **A replay shows consistency, not truth.** It agrees with the registries a receipt names; it cannot show that they are the right ones.
- **Node answers are not signed.** A receipt records what a node said. The cross-check against a second node is off by default.

The full list is the threat model's section 5, and the reference below keeps the older list with its details.

## Build from source and run locally

You need Node 22 or newer and pnpm, which is provided through corepack (`packageManager` is `pnpm@12.25.1`).

```
corepack enable
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

`pnpm test` is every test of the repository, offline, over responses recorded from the live Concordium testnet; the live-network tests are skipped unless asked for. Other scripts of the root `package.json`: `pnpm typecheck` (build, then typecheck every package), `pnpm format:check`, `pnpm test:chain` (reads the live testnet), `pnpm test:live` and `pnpm test:live:bind` (spend testnet money; they need the key files named in `.env.example`), and `pnpm allegedly <command>` (runs `node packages/cli/dist/bin.js`).

The suite includes property-based tests (fast-check) and a differential test against an independent Python implementation (`spec/differential_check.py`). They run with one fixed seed, 20261203, which each file prints. `AA_FUZZ_SEED=<n>` changes it, and `AA_FUZZ_LONG=1` runs twenty times as many cases for a longer soak (do not use it in a normal run).

**The site and the docs** (`apps/web`, Next.js): `pnpm --filter @allegedly-autonomous/web dev`, or `build` and `start`. Two variables, both read on the server only and never under a `NEXT_PUBLIC` name, connect it to the public service: `AA_API_URL` and `AA_PROXY_SECRET`. `AA_CCD_NODE_URL` names the node the same-origin relay talks to. With no service behind it, the app shows "service not reachable" and the verifier and the docs still work. `node apps/web/scripts/docs-facts.mjs` rewrites the docs' facts snapshot from the repository, and `node apps/web/scripts/render-brand.mjs` renders the logo kit.

**The seller, the facilitator, the agent and the operator tool** (`apps/demo`): see "The gate and the demo seller" in the reference below. **The public service** is one process, `pnpm --filter @allegedly-autonomous/demo public` (`apps/demo/src/public-main.ts`), built by `apps/demo/Dockerfile` and deployed with `railway.json`. Its variables are named in `.env.example` (names only, no values): the volume path `AA_DATA_DIR`, the seller's address `AA_SELLER_PAY_TO`, the sponsor account `AA_CCD_SPONSOR_ADDRESS`, the node `AA_CCD_NODE`, the four secrets (`AA_PROXY_SECRET`, `AA_FACILITATOR_KEY`, `AA_RECORDER_KEY`, `AA_CCD_SPONSOR_KEY`, each also in a `_FILE` form, exactly one of each pair), the request rates and the three daily sponsor limits (`AA_SPONSOR_PER_ACCOUNT_PER_DAY`, `AA_SPONSOR_PER_CLIENT_PER_DAY`, `AA_SPONSOR_GLOBAL_PER_DAY`), and the budgets.

**Keys.** Key files live in a private directory outside the repository (mode 700, files mode 600), and the variables hold the paths to them, never the keys. `scripts/secrets-sweep.mjs` searches a set of folders for the private values held in a secrets directory and reports where, without printing a value: see the reference below.

## Repository layout

| Path               | What it is                                                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/core`    | The library: x402 payment checks, key recovery, the chain reader, the resolver, receipts and replay. Runs in Node and in browsers.                                                                           |
| `packages/cli`     | The `allegedly` command line tool: `resolve`, `replay`, `bind`, `key`, `card`, `link`, `mandate`, `attest`, `modules`, `bundle`, `log` and `audit`. Node only.                                               |
| `packages/binding` | The binding proof file format and its checker, and the registry contract parameters. Pure functions: it signs and sends nothing.                                                                             |
| `packages/gate`    | The seller-side gate for x402 payments: resource server hooks, throttling, trust on first use, signed receipts and a store.                                                                                  |
| `packages/mcp`     | A read-only MCP server (stdio): six tools over the resolver, the replay, the card check, the payee check and the bundle verifier.                                                                            |
| `apps/web`         | The site: the landing page, the case-file app (`/app`), the verifier (`/app/verify`) and the docs (`/docs`), with the same-origin forwarder and node relay, the Open Graph previews and the logo-kit script. |
| `apps/demo`        | A demo seller on Base Sepolia that uses the gate, a minimal headless paying agent, a facilitator, the operator tool for the Concordium side, and the public service the site talks to.                       |
| `evidence/`        | What the system did on the live testnets, as files, with an index of claims and transactions (`evidence/README.md`).                                                                                         |
| `spec/`            | The receipt, binding proof, log and bundle JSON Schemas, test vectors, the Python verifiers, and the threat model.                                                                                           |
| `assets/brand/`    | The logo kit: the wordmark, the seal mark and a cover image, as SVG with text converted to outlines and as PNG, with a README on which file is for what.                                                     |
| `scripts/`         | `secrets-sweep.mjs` (searches folders for the private values of a secrets directory) and `gitignore-lite.mjs` (which files git would not ignore), repository-level checks.                                   |
| `.env.example`     | The names of every environment variable, with no values.                                                                                                                                                     |
| `railway.json`     | The deployment of the public service (a Dockerfile build, a health check at `/health`).                                                                                                                      |

## Reference

The mechanics, for readers who want them: each block opens on its own. They describe the code as it is; the numbered invariants and the tests behind each claim are in `spec/threat-model.md`.

<details>
<summary><strong>The command line</strong>: every command, the exit codes, the settings</summary>

Build first, then run the tool from the repository root with `pnpm allegedly <command>`.

```
allegedly resolve <payment.json> --requirements <requirements.json> [--policy <policy.json>] [--out <receipt.json>] [--prior-token <hex>] [--now <unix seconds>] [--trusted-modules <file>] [--receipt-version 2|1]
allegedly replay <receipt.json> [--evm-rpc <url>] [--json] [--no-recorder-check] [--trusted-modules <file>]
allegedly modules [--network testnet|mainnet] [--trusted-modules <file>] [--json]
allegedly bind request|sign|verify|status    (see "Binding an agent key" below)
allegedly mandate build|check                (see "The owner mandate" below)
allegedly card check <token> [--network testnet|mainnet] [--block <hash>] [--json]   (see "Agent cards and the badge")
allegedly attest build|check                 (see "Owner attribute attestations" below)
allegedly key status (--public-key <hex> | --proof <proof.json> | --key-file <path>) [--network testnet|mainnet] [--json]   (see "Mainnet, read only")
allegedly link check <cis8004 token> [--evm-rpc <url>] [--json]   (see "An ERC-8004 link on Base Sepolia")
allegedly bundle --relationship <payer key | address | account | agent token> --seller-data <dir> [--agent-log <file>] --out <file>
allegedly bundle verify <file> [--online] [--json]   (see "Evidence")
allegedly log verify <log> [--anchors <file>] [--online] [--json]   (see "Evidence")
allegedly audit --agent-log <file> --seller <origin> [--online] [--json]   (see "Evidence")
```

`resolve` takes the decoded x402 payment payload (or the base64 text of the `PAYMENT-SIGNATURE` header) and the seller's payment requirements. It prints a receipt, or writes it to `--out`. The exit code is 0 if the payment is accepted, 1 if it is refused and 2 for bad usage. The receipt is version 2 unless `--receipt-version 1` is given; that flag makes the frozen legacy format, reads only the legacy `eip155` namespace, has no module check, and the output says "version 1 (legacy, chosen with --receipt-version 1 ...)".

`modules` prints the module reference each registry runs now (read at the last finalized block) next to the trusted set, and exits 1 if any registry runs a module that is not trusted. It is how an operator reviews a contract upgrade before adding the new reference to the trusted set. See "Module pinning" below.

`replay` recomputes everything in a receipt that can be recomputed, re-reads every chain read at the pinned block, and prints a pass, fail, skip or warn for each check. The exit code is 0 if no check failed. For a signed receipt it also looks up the recorder's own key at the same block (`recorder.accountable`): pass means the key that signed the receipt was a registered, active agent then, and warn means it was not. A warn does not fail the replay. This costs extra node requests and time on each replay; `--no-recorder-check` leaves it out.

Settings come from environment variables. Values are paths or URLs, never keys. See `.env.example`.

| Variable                                            | Used for                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `AA_RECORDER_KEY_FILE`                              | Path to a key file. If set, `resolve` signs the receipt with that recorder key.       |
| `AA_CONCORDIUM_GRPC_URL`, `AA_CONCORDIUM_GRPC_PORT` | Concordium node to read. Defaults to the public testnet node.                         |
| `AA_CONCORDIUM_ENDPOINTS`, `AA_ALLOW_PLAINTEXT`     | An ordered list of nodes, for failover. See "Nodes, failover and the cross-check".    |
| `AA_CROSSCHECK`, `AA_NODE_DEADLINE_MS`              | Confirm each pinned block with a second node (off by default); the per-call deadline. |
| `AA_MODULES`, `AA_TRUSTED_MODULES_FILE`             | The seller's module policy (`refuse` or `record`) and its trusted module set.         |
| `AA_EVM_RPC_URL`                                    | EVM endpoint for the optional settlement check in `replay`.                           |
| `AA_AGENT_KEY_FILE`                                 | Path to the agent's EVM key file, for `bind sign` and `bind status --key-file`.       |

</details>

<details>
<summary><strong>Binding an agent key: <code>allegedly bind</code></strong>: request, sign, verify, status, with a live run</summary>

An agent's EVM key becomes accountable when its Concordium owner binds it to their account in the CIS-8 key registry. The binding needs the key's consent: a signature, by the agent's key, over bytes that name the account, the registry and the chain. `allegedly bind` does the agent's side of that and gives the owner a way to check the result without trusting any web page. Everything runs against the Concordium testnet. This project binds nothing on mainnet, and `--network mainnet` is refused.

```
allegedly bind request --account <concordium account> --label <text> [--network testnet] [--chain-id <n> | --namespace eip155:<n> | --legacy-namespace] [--out <request.json>]
allegedly bind sign <request.json> --out <proof.json> [--key-file <path>] [--expect-account <account>] [--yes]
allegedly bind verify <proof.json> [--account <concordium account>] [--namespace <namespace>] [--chain] [--json]
allegedly bind status (--public-key <hex> | --proof <proof.json> | --key-file <path>) [--chain-id <n> | --namespaces <list>] [--prior-token <hex>] [--expect-owner <account>] [--json]
```

1. **request** (the owner, or the owner console) writes a request file: the account, the network's genesis hash, the key registry (the trusted one for the network, from the build's configuration), the namespace, the scheme `ethereum-personal-sign`, a label and a creation time. It carries no key. The namespace is `eip155:<chain id>`, by default `eip155:84532` (or the chain of `AA_PAYMENT_NETWORK`, or `--chain-id`). The bare `eip155` of the first deployments is legacy: it is written only with an explicit `--legacy-namespace`, and the command prints that it is legacy.
2. **sign** (the agent) reads the agent's EVM key from a file (`--key-file` or `AA_AGENT_KEY_FILE`; never the key itself on the command line), builds the canonical bytes itself from the structured request, prints a summary and waits for a typed `yes` (or `--yes`), signs with a standard `personal_sign` and writes the proof file. It refuses a request for another chain or for any registry other than the trusted one, it takes no raw bytes or hex to sign, and it never prints the key. `--expect-account` makes it refuse a request that names any other account.
3. **verify** (the owner) recomputes everything from the fields: the canonical bytes, their sha256, the key the signature recovers to, and the address, and compares the network, the registry, the namespace and the scheme with what this build trusts. A declared value in the file is never taken on trust. With `--chain` it also reads the registry at the last finalized block and shows whether the key is bound yet (a `WARN` before the owner submits it is normal).
4. The owner **submits** the proof from their own account. The demo operator tool does it: `pnpm --filter @allegedly-autonomous/demo ops submit-proof <proof.json>`. It runs the same checks first, and needs no key of the agent's.
5. **status** shows the key's binding and the agent behind it at the last finalized block, with the verdict the gate would reach. The registry is keyed by public key, so `status` takes a public key, a proof file or the agent's key file. An EVM address alone cannot be looked up, and the command says so (inferred, not observed directly: the CIS-8 key types are public key encodings, and an `ownerOfKey` probe with address-style key types failed). It reports every namespace it checked (by default `eip155:<chain id>` and the legacy `eip155`, read at one finalized block), the key and agent found under each, the namespace the gate would select, and the verdict, which can be `binding_conflict`. When an agent used to stand behind the key, `--prior-token` names it and the output says whether it was revoked, transferred or unlinked; `--expect-owner` is the owner that relationship referred to.

Unsafe input fails closed with exit code 2: an unknown network, a request that names another chain or an untrusted registry, a missing or extra field, a file that is not a regular file or is larger than 16 KiB, malformed JSON, a key given where a path belongs. An exit code of 1 means a check failed, or the agent said no.

Example, from a live run on the Concordium testnet on 2026-12-03 with the demo payer key and the demo owner account (the key was bound and the agent repointed to it in the key migration):

```
$ allegedly bind request --account 4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR --label "demo payer" --out request.json
wrote the binding request for 4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR on testnet under eip155:84532 to request.json

$ allegedly bind sign request.json --key-file payer.key --expect-account 4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR --out proof.json --yes
BINDING SUMMARY (read this before signing)
  agent EVM address     0x999cC0E436d368FA77126eb5c956996FF060eDC0
  Concordium account    4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR
  network               testnet (genesis 4221332d34e1...)
  key registry          12801,0
  namespace / scheme    eip155:84532 / ethereum-personal-sign
  label (not signed)    demo payer
  message               251 bytes, sha256 91d2feb67745f99651d04830afcc4bc02e600ea1f28ddf3a1801bf99ccf551dc
  Signing is permanent consent: the owner of that account can bind this key to it at any time.
wrote the proof to proof.json

$ allegedly bind verify proof.json --account 4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR --chain
  PASS  format         all fields present, in form, and no others
  PASS  network        the genesis hash is the expected network's
  PASS  registry       the key registry is the trusted one (12801,0)
  PASS  namespace      namespace is eip155:84532
  PASS  scheme         scheme is ethereum-personal-sign
  PASS  account        names the expected account 4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR
  PASS  canonical      the 251 canonical bytes recomputed from the fields equal the file's
  PASS  sha256         the sha256 of the recomputed bytes equals the file's
  PASS  signature      the signature over the recomputed bytes recovers to the declared public key
  PASS  address        the address is the one the public key hashes to (0x999cC0E436d368FA77126eb5c956996FF060eDC0)
  PASS  chain.genesis  the node is on the network the proof names
  PASS  chain.binding  under eip155:84532 the key is bound and Active under the named account at finalized block 1db1c91a14fa (height 51593589)
result: PASS

$ allegedly bind status --key-file payer.key
key          0x999cC0E436d368FA77126eb5c956996FF060eDC0  public key 027982a89ff691861f96953c250fb81720b31c4ffca6bd6f4bab872e2c1169e7c2
network      testnet
block        height 51593590, hash e5e5843cbfd7... (last finalized)
checked      2 namespaces, most specific first
  eip155:84532  Active, owned by 4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR; agent token 6b06000000000000, Active, owned by 4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR
  eip155        Revoked, owned by 4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR; no agent linked
selected     eip155:84532, token 6b06000000000000, owner 4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR
verdict      accept: accountable
```

The `sign` run used `--yes`; without it the summary ends with a prompt that waits for a typed `yes`. The key had already been bound, so `verify --chain` passes the last check. Before the owner submits a proof, that line is a `WARN`, for example `WARN  chain.binding  the key is not bound under eip155:84532 at finalized block 86e0c056b336 (height 51592265): the proof has not been submitted`, and the run still ends with `result: PASS`. The `status` verdict is the one a gate would reach: the key is Active under `eip155:84532` with an Active agent of the same owner, so that namespace is selected, and the legacy bare binding is Revoked.

**A signed proof is permanent consent.** It has no nonce and no expiry, and nothing on chain consumes it. Whoever holds it can submit it again, from the account it names, whenever the key is not bound to that account, with no further signature from the key. This happened in the M0c testnet run: in transaction `635980e893f1fe92e028ed02c14e2a93989f8719e771faacb643053adc8e5458`, an owner re-registered a key that had been displaced, from its stored proof, without the key. (The chain shows that transaction to be a finalized `CIS-8.registerExternalKey` call on the key registry; that it reused a stored proof is the run's own record.) That is useful to an owner and a risk to an agent. Give a proof only to the owner of the account it names, and treat a proof as sensitive as the permission it is.

**A second registration under the same namespace displaces the first (observed).** In the displacement and card checks, on Concordium testnet with throwaway keys and accounts, account C submitted a fresh proof that key K signed for C, while K was Active under the bare `eip155` for account A (Concordium transaction `7896bef4...`). The registry's record for K changed owner from A to C: its total count of key records stayed the same, so A's record was replaced, not joined by a second one. A's agent still pointed at K, and the gate's verdict for a payment signed by K changed from accept to `owner_mismatch`. C could not then register its own agent on K: the node rejected it with -7204 (`ExternalReferenceTaken`) while A's agent held the reference. So what a key holder does to the owner with one transaction is make the owner's agent stop being accountable. **Then the owner's own recovery opens the takeover (observed, the attestation checks):** account A revoked its agent (Concordium transaction `2701ec71...`), which freed the reference, and account C then registered an agent of its own on K (transaction `901f870e...`; the same call had been rejected with -7204 before). The gate's resolution for K then accepted it, selecting owner C and token `9506000000000000`: a seller with no pin attributes payments signed by K to C. A seller with a pin to the original owner refuses it as `pin_mismatch` on the owner. The rotate-then-register path is not run and stays inferred. The permanent-consent caution above is why this matters: a proof the key signs is all the holder needs, and the holder needs the key. Evidence and method are in `spec/threat-model.md`, section 2.1 (`apps/demo/scripts/displacement-live.ts`).

**What the signature covers.** The account, the key registry, the genesis hash, the namespace, the key and the scheme. It does not cover the label or the creation time, which are there for the owner's eyes. Anyone who holds a proof can change them without invalidating it, so nothing may rest on them. The format check refuses a label with control, line-separator or invisible formatting characters, so a label cannot disturb a terminal when it is shown in the signing summary.

</details>

<details>
<summary><strong>Worked examples: replaying recorded receipts</strong>: a live receipt and a settled payment, with the output</summary>

**Worked example: replay the recorded live receipt**

`packages/core/test/fixtures/live/` holds a receipt that was produced by `allegedly resolve` for a payment built from a testnet payer key. The payment was never settled. Replaying it needs network access, because it re-reads the pinned block from the public testnet node.

```
pnpm allegedly replay packages/core/test/fixtures/live/receipt.json
```

```
receipt f5f0361e6f61f207d0e8ef66f8fd34fbf51dda4600dd0f7d4041772b88f3262d
  PASS  receipt.id                               id matches the canonical body
  PASS  policy.hash                              policy hash matches
  PASS  payment.snapshot                         the recorded payment reproduces, including the EIP-712 digest
  PASS  payment.signer                           the recovered key and address match
  PASS  payment.verdict                          the payment-level outcome reproduces
  PASS  chain.registry                           the receipt reads the registry contracts this verifier trusts
  PASS  chain.genesis                            genesis hash and network id match
  PASS  chain.block                              the block is finalized and its height and slot time match
  PASS  read.ownerOfKey.module                   module reference matches
  PASS  read.ownerOfKey.parameter                the read was about the recovered key (or the context token)
  PASS  read.ownerOfKey.return                   return bytes are identical
  PASS  read.agentByExternalReference.module     module reference matches
  PASS  read.agentByExternalReference.parameter  the read was about the recovered key (or the context token)
  PASS  read.agentByExternalReference.return     return bytes are identical
  PASS  verdict.reevaluated                      the verdict, pin result and decoded fields reproduce from the recorded bytes
  PASS  recorder.signature                       signed by 0x0fb88eece95F21eD9cca3CeAc23B9b0531cb1618
  WARN  recorder.accountable                     the recorder key was not an accountable agent at block height 51551759: key_not_bound
  SKIP  settlement                               no settlement addendum
result: PASS
```

The warning is expected here. This receipt was signed by a throwaway recorder key that was never registered, so the replay says so and still passes.

**Worked example: a settled payment**

`packages/core/test/fixtures/settled/` holds the receipts of two real payments of 0.001 USDC that the gate checked and the self-hosted facilitator settled on Base Sepolia, with the output of the CLI replaying them live. With `--evm-rpc` the replay also reads the settlement transaction from Base Sepolia and checks that the token emitted `AuthorizationUsed` for this payer and nonce:

```
pnpm allegedly replay packages/core/test/fixtures/settled/settle-a.json --evm-rpc https://sepolia.base.org
...
  PASS  recorder.signature                       signed by 0xde14d2E731dD2a0d06270dC89D7280be0C9eA1d6
  PASS  recorder.accountable                     the recorder key is bound to an active agent (token 5d06000000000000) owned by 3aazMFk2EmNPwzjhPtwKB4vzdAPCD1ygFYpaetn7RQB1z8ohFs at block height 51574949
  PASS  settlement                               the token emitted AuthorizationUsed for this authorizer and nonce
result: PASS
```

The settled receipt names the receipt made at verify in `body.settle.verifyReceiptId`, and the settlement is the unsigned addendum next to the signed body.

The same folder has the `payment.json` and `requirements.json` that produced the receipt. The payment's validity window has long closed, so resolving it now is refused as expired. To resolve it as of the time the receipt was made, pass that time with `--now`, using the `observedAtUnix` value from the receipt:

```
pnpm allegedly resolve packages/core/test/fixtures/live/payment.json \
  --requirements packages/core/test/fixtures/live/requirements.json \
  --now 1796162626
```

This reads the chain as it is now, so the verdict reflects the current registry state, and the receipt it prints will have a different block and id.

</details>

<details>
<summary><strong>The gate and the demo seller</strong>: the hooks, abuse control, the facilitator, the agent, the operator tool</summary>

`packages/gate` sits in front of an x402 resource server and registers three hooks on it.

- Before verify, it resolves the payer's signature to an agent (pre-checks first, then reads at one finalized block) and refuses with `aa_not_accountable:<reason>` if it does not resolve.
- Before settle, it rechecks. If the finalized block has not moved since verify, the verify result is reused. Otherwise the two registry reads are repeated at the new block, pinned to the owner and token seen at verify, so any change in who stands behind the key refuses the settlement.
- After settle, it attaches the settlement (network and transaction hash) to the receipt as the unsigned addendum.

Every verdict becomes a receipt, signed by a dedicated recorder key (the path is in `AA_RECORDER_KEY_FILE`) and appended to a receipt store, an append-only file under `AA_DATA_DIR`. A gated response carries the receipt id in the `X-Allegedly-Receipt` header. The receipt made at verify and the one made at settle are separate receipts; the settle one names the verify one in `body.settle`.

Abuse control runs before any chain read: a token bucket per client address, a token bucket per payer (keyed on the signer that was recovered, not on the `from` field the payer states), and a cap on concurrent chain reads that turns excess payments away instead of queueing them. A throttled payment gets the reason `rate_limited` and never touches the chain. At most one throttle receipt per payer per minute is written, so a flood cannot fill the store.

The policy has allowed networks, optional fixed pins per payer, and optional trust on first use. With trust on first use, the first accepted receipt for a payer key pins its Concordium owner, and a later payment from the same key under a different owner is refused with `pin_mismatch`. The default pins the owner only, so an owner who registers a new agent for the same key is still accepted. `AA_TOFU=owner+token` pins the token too.

`apps/demo` has a seller built with Hono, a paying agent, and a facilitator service. The seller takes payments on Base Sepolia. A facilitator is the service that checks a payment with the token contract and submits the transfer, and it pays the gas for that. The seller uses this repository's own facilitator by default (`AA_FACILITATOR=self`). `AA_FACILITATOR=public` uses the public x402.org one, and `AA_FACILITATOR_URL` overrides the address for either.

```
pnpm build
# the facilitator: its own key file, and its account needs Base Sepolia ETH for gas
AA_FACILITATOR_KEY_FILE=<key file> AA_FACILITATOR_PAYTO_ALLOW=<seller address> pnpm --filter @allegedly-autonomous/demo facilitator
# the seller
AA_SELLER_PAY_TO=<address> AA_DATA_DIR=<directory> AA_RECORDER_KEY_FILE=<key file> pnpm --filter @allegedly-autonomous/demo seller
# the agent
AA_PAYER_KEY_FILE=<key file> pnpm --filter @allegedly-autonomous/demo agent http://127.0.0.1:4021/api/ping
```

The facilitator is the official x402 implementation (`@x402/core` and the `@x402/evm` exact scheme) behind `GET /supported`, `POST /verify` and `POST /settle`, the same wire format as the public one. It adds only edge checks: loopback by default, an optional bearer token (`AA_FACILITATOR_AUTH_FILE`, which the seller sends too), only the configured network, a cap on the amount of one payment, a list of recipients it will serve (on by default: the seller's own pay-to address, so the gas account can only settle payments to the demo seller; `any` must be written out), a body size limit, per-caller throttles, and one settlement at a time because they share one account and transaction counter. It advertises only the network it serves. A payment scheme is added to it by appending a registration to the list in `apps/demo/src/facilitator-main.ts`, which is where a Concordium scheme would go later.

The local demo seller’s paid routes are `GET /api/ping` (0.001 USDC) and `GET /api/report` (0.002 USDC); the public service configures only `GET /api/ping` and serves no `/api/report`. The free routes are `GET /health`, `GET /receipts` (recent receipts as summaries) and `GET /receipts/:id`. CORS headers are sent only for the origins in `AA_CORS_ORIGINS`. The seller listens on loopback by default.

A receipt holds the payer's signed payment authorization, which anyone who has it can submit on chain until it is settled or expires. So the list endpoint shows a receipt only once it has a settlement or its authorization has expired, and a receipt is otherwise served only by its id, which only the payer is given. Treat receipt ids from live payments as private until then.

At startup the seller also warms its chain reader: it reads both registries once (the genesis hash, the finalized block, each contract's module, the module schemas and one full lookup round trip), and it reports ready only when that has finished, failed or run for 20 seconds. A failed warm-up is logged and does not stop the seller, since a cold first read is slow and never wrong. `GET /health` shows `warmup` as `running`, `done`, `failed` or `skipped`. The public testnet node is erratic, so first-request times vary whatever the seller does. What warm-up removes is the first request's genesis read and parameter encoding (which carries the schema fetch). `apps/demo/scripts/latency.ts warmup <cold|overlap|warm>` measures it.

The demo agent pays only on Base Sepolia and never more than 0.01 USDC per call. The operator tool changes the Concordium side: `pnpm --filter @allegedly-autonomous/demo ops status|bind|register|revoke|set-reference|revoke-key|submit-proof` with the variables in `.env.example`. `ops submit-proof <proof.json>` is the owner's side of `allegedly bind sign`, and needs no key of the agent's. Every `ops` command acts under `eip155:<chain id>` (default `eip155:84532`, or the chain in `AA_PAYMENT_NETWORK`) unless `--namespace` names another; the bare legacy `eip155` is accepted only together with `--legacy-namespace`, and the tool prints that it is legacy. `ops set-reference` repoints an agent at a key bound under another namespace, and `ops revoke-key --dry-run` asks the node to run the key revoke as the owner without sending it.

`pnpm test:live` runs the opt-in live scenarios (a settled payment, a refusal after the agent is revoked, and re-linking to a fresh agent). It spends testnet money, so it needs `AA_LIVE_TESTS=1`, which the script sets, and the key files named in `.env.example`. It starts the self-hosted facilitator itself. It first checks that the facilitator's account holds Base Sepolia ETH, checks again every 30 seconds for up to 15 minutes if it does not, and then stops with a message. `AA_LIVE_FACILITATOR=public` uses the public facilitator instead.

`pnpm test:live:bind` runs one more opt-in scenario: it makes a throwaway agent key and a throwaway Concordium account (credential and faucet), then runs `bind request`, `sign`, `verify --chain`, submits the proof with the operator code, and checks that `bind status` shows the key bound. It spends testnet CCD only. It needs `AA_CONCORDIUM_SEED_FILE`, `AA_CONCORDIUM_IDENTITY_FILE` and `AA_LIVE_BIND_CRED`, a credential number that has not been used before under that seed, so each run needs a new one.

`apps/demo/scripts/latency.ts revoke` measures how long a revocation takes to turn into a refusal, using real revokes and no payments. It prints the timeline of each run: when the revoke was submitted, when its block was produced, when the client saw it finalized, when an independent poller did, and each of the gate's reads with the finalized block it used.

</details>

<details>
<summary><strong>Namespaces and receipt v2</strong>: the decision order, the freeze</summary>

The key registry names a key by `{key type, namespace, public key}`, and two namespaces are two independent keys. The first deployments used the bare namespace `eip155`; CIS-8 names chains with CAIP-2, so new bindings use `eip155:<chain id>`. A gate therefore accepts an ordered list of namespaces (policy field `acceptNamespaces`, default `["eip155:<payment chain id>", "eip155"]`; more entries are opt-in) and reads every one of them at one pinned finalized block. It decides in this order:

1. If any two accepted namespaces hold key records (of any status) with different owners and at least one is Active, it refuses `binding_conflict`. The detail names each namespace, owner and status.
2. Otherwise it selects the most specific namespace that has an Active key and an Active agent with the same owner as the key. That namespace is the matched one.
3. Records of the same owner in other namespaces (a key with no agent, a revoked legacy binding, a second agent) are recorded and are not a conflict.
4. Otherwise the existing reasons keep their meaning: `key_not_bound`, `key_revoked`, `key_bound_no_active_agent`, `owner_mismatch`.

The gate now emits receipt v2 only. Receipt v2 is frozen: the SHA-256 of its schema is recorded in `spec/receipt-v2.schema.sha256` and a test fails if the schema changes, and what v2 gained and when is in `spec/receipt-v2-history.md`. v2 (`spec/receipt-v2.schema.json`, `spec/vectors/receipt-v2.vectors.json`) records the accepted list, the matched namespace, one decoded match per namespace and the reads of each; its recorder message prefix is `allegedly-autonomous/receipt/v2:`, and the id is still the SHA-256 of the RFC 8785 body. Receipt v1 is frozen: its schema, vectors and fixtures are unchanged, and `validateReceipt` and `replay` read `v` and apply that version's rules. A read id a verifier does not know is reported as `skip`, not `fail`. `allegedly resolve` makes a v2 receipt by default; `--receipt-version 1` makes the legacy one. Binding proof v2 (`spec/binding-proof-v2.schema.json`) only widens the namespace to `eip155` or `eip155:<digits>`; v1 proof files stay valid.

</details>

<details>
<summary><strong>The owner mandate</strong>: the grammar, the policy, the live evidence</summary>

An owner can limit what the gate accepts from an agent's key by writing one metadata entry on the agent token: key `aa/mandate`, value

```
v=1;owner=<concordium account>;net=<eip155:chainId>;asset=<0x token>;max=<atomic units>;payees=<0x address>|<0x address>;exp=<unix seconds>
```

`v`, `owner`, `net` and `exp` are required, and at least one of `asset`, `max` and `payees`. The value is ASCII, with no quotes and no spaces, and at most 476 bytes (the registry's limit is 486 bytes for key plus value). The parser is strict: a duplicate field, an unknown field, a character outside `A-Za-z0-9=;:|`, or a bad value makes the mandate malformed. Addresses compare without regard to case. Observed on testnet with dry runs (`evidence/mandates/grammar-dry-run.txt`): the registry accepts every character the grammar uses, and refuses a quote, an ampersand, an apostrophe, angle brackets and a backtick (it accepts a space, which the grammar still forbids). With asset and max present, 7 payees fit (458 bytes) and 8 do not (501); with only payees, 8 fit (443 bytes) and 9 do not (486 plus the key). The most the grammar allows is 16 payees, so the size limit is the one that binds: **7 payees with an asset and a max, 8 with payees alone**.

`policy.mandate` (seller setting `AA_MANDATE`) is `off` (the library default), `enforce` (the demo seller's default) or `require`. It is read at the pinned block, after everything else accepted, for the selected agent only:

| Status (at the pinned block)                                                    | `enforce`                                                                                                      | `require`                  |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------- |
| absent (no entry, or an empty one)                                              | recorded, accepted                                                                                             | refused `mandate_required` |
| stale (the mandate names another owner than the agent has now)                  | recorded, accepted, never enforced                                                                             | refused `mandate_required` |
| malformed                                                                       | refused `mandate_violation`, field `malformed`                                                                 | the same                   |
| expired (`exp` at or before the slot time of the pinned block, never the clock) | refused `mandate_violation`, field `expired`                                                                   | the same                   |
| valid                                                                           | the payment's network, asset, amount and payee are checked; a break refuses `mandate_violation` with the field | the same                   |

The receipt holds the `getMetadata` read (so it is replayed byte for byte), `decoded.mandate` (status, the stored bytes, the parsed mandate when valid, whether the owner matches) and `policy.mandate`. `allegedly mandate build` prints a value from flags, and `allegedly mandate check` says what the gate would do with a stored value and a payment (judging expiry by `--at`, since the gate uses the block's time). Live evidence from the mandate and key-rotation checks on testnet and Base Sepolia (2026-12-02 and 2026-12-03; `evidence/mandates/` and `evidence/key-rotation/`), every receipt replayed PASS: a mandate with max 2000 (twice the demo price of 1000), payee the demo seller only and an expiry 10 minutes out (Concordium transaction `1ef3cf43...`), a payment of 1000 accepted and settled (receipt `529437177288...`, `0xa2d62760...`), 3000 refused `mandate_violation:max` (receipt `9f8e7186b1c6...`), a payee outside the list refused `mandate_violation:payee` (receipt `717c9b8ed64c...`), the same payer after the expiry refused `mandate_violation:expired` (receipt `4fda9325abb1...`), then the mandate cleared (transaction `cf4e5cce...`) and the default demo run accepted and settled (receipt `32a6301c681c...`, `0xd8633871...`). The two refusals above max and payee came through the gate's verify hook with a signed authorization that was never submitted anywhere, because the demo seller's price is fixed at 1000. Full list in `spec/threat-model.md`, invariants 19 to 23. `pnpm --filter @allegedly-autonomous/demo ops mandate show|set|clear` reads, writes and clears it. The agent registry has no entrypoint that removes a metadata entry (its entrypoints are register, setMetadata, setExternalReference, revoke and reads), but it accepts an empty value, which the gate reads as no mandate: `clear` writes one. `clear --expired` writes an explicitly expired mandate instead, which `enforce` refuses.

</details>

<details>
<summary><strong>Owner attribute attestations</strong>: what a seller can ask, how the proof reaches it</summary>

A seller can ask the agent's owner to show facts about their own Concordium identity: that they are at least N years old, that their ID document has not expired, that they live in one of a set of countries. The owner proves them with a verifiable presentation (a zero-knowledge proof, made headless on the owner's machine) and anchors its hash on the agent token: metadata key `aa/attestation`, value `v=1;sha256=<64 hex>`, the SHA-256 of the presentation's RFC 8785 canonical JSON. Seller setting `AA_ATTESTATION` is `off` (the default), `record` (check it, write the outcome in the receipt, accept anyway) or `require` (refuse a payment with no attestation, `attestation_required`, and one whose attestation fails any check, `attestation_invalid` with the first failed check as its detail); what it must show is a small JSON file (`AA_ATTESTATION_REQUIREMENT_FILE`: `{"maxAgeSeconds": 3600, "statements": [{"type": "minAge", "years": 18}, {"type": "idNotExpired"}, {"type": "countryIn", "countries": ["DE", "DK"]}]}`) and it is advertised in the existing x402 extension.

The checks, in order, all at the finalized block the gate pinned for the payment and never by the local clock: `hash` (the presentation is the one the owner anchored), `proof` (the SDK verifies it against the credential's public data and the chain's parameters read at that block), `status` (the credential is Active there), `owner` (it belongs to the account that owns the agent), `nonce` (SHA-256 of `allegedly-autonomous/owner-attestation/v1|<token address>|<owner account>`, and the resource id is the token address), `context` (the block the proof names is a real finalized block, not after the pinned block), `freshness` (within `maxAgeSeconds` of the pinned block by slot times) and one check per required statement, judged on the pinned block's date. The receipt (v2) holds the anchor read, the node reads by response hash (`nodeReads`), `decoded.attestation` and `policy.attestation`; the presentation sits beside it in `attachments`, so a replay re-verifies the proof from the receipt and the chain.

**How the presentation reaches the seller.** Not in the payment. With three statements the presentation is 6,562 bytes, and carried in `PaymentPayload.extensions["allegedly-autonomous"]` the `PAYMENT-SIGNATURE` header is 12,956 bytes (measured with the real x402 encoder; 4,188 without; `evidence/payee-and-preflight/header-size.json`), which is over the 8 KB line this project set, and the extra field itself is fine (the real client merges it and the real seller-side echo validation passes it; `apps/demo/test/carriage.test.ts`). So the agent (`AA_ATTESTATION_FILE`, with `AA_AGENT_TOKEN`) uploads it to the seller's `POST /attestations/<agent token>` (at most 32 KB, rate limited per client and in all, kept only if its canonical hash is the one the owner anchored on THAT token, read at a finalized block, and only while the bounded store has room: it refuses new uploads when full and never evicts) and the payment carries only `{"sha256": ...}` (4,312 bytes). The seller's server sets `maxHeaderSize` to 16,384 explicitly, the same as Node's default.

`allegedly attest build` makes the presentation (it needs the owner's seed file and identity file, which it reads and never prints), `allegedly attest check <presentation> --token <token>` runs every check the gate runs except the payment, and `ops attest set --file <presentation>` writes the anchor, from the owner account, only if the file passes that check for the token and the owner.

What it does not do: it is not a verified human. A testnet identity is self-asserted, and the presentation's weak-linking proof is empty, so control of the account is shown only by the owner writing the anchor. Evidence and the invariants are in `spec/threat-model.md` (section 2.12, invariants 29 to 34, mutations 26 to 36). Live (2026-12-03; `evidence/attestation/`): the agent of a throwaway account (token `9806000000000000`, owner `4jipdzJv...`) under `require` with its attestation settled in `0xb21ee448...` (receipt `8eed010ba860...`); with none, with one character of the presentation changed, and for a demo agent whose owner has no attributes it was refused (`attestation_required`, `attestation_invalid:hash`, `attestation_required`), and under maximum age 60 seconds and a country set that excludes the identity's, refused on `freshness` and `statement:countryIn`; under `record` with a requirement it did not meet, it settled and was flagged. Every receipt replays PASS.

</details>

<details>
<summary><strong>The native Concordium rail</strong>: sponsored payments, payee resolution, owner onboarding</summary>

The seller can take payments on Concordium itself, beside the EVM rail, through the x402 `exact` scheme of `@x402/concordium` 2.32.0 (pinned; its source was read before use). The payer signs a **sponsored** transaction (a CCD transfer, or a protocol-level token transfer) that names the facilitator's account as sponsor; the facilitator verifies it, adds its signature, submits it and pays the fee in CCD. The sender pays no fee: measured on testnet on 2026-12-03 (`evidence/native-rail/native-payments/fee-info.json`), one sponsored CCD transfer cost the sponsor 635 energy, 5,689,316 microCCD (5.69 CCD), and the sender 1,000 microCCD, the amount, and nothing else.

How the payer is identified is different, and the gate says so: there is no key to look up. The payment names its agent at `extensions["allegedly-autonomous"].agentToken`, and the gate (before the facilitator is asked for anything) decodes the transaction strictly, requires the sponsor to be the facilitator's advertised fee payer, reads the sender's account keys at the pinned block and verifies the sender's signature against them, reads the agent (Active) and its registered wallet (`getAgentWallet`), and accepts only if the wallet is the sender. The owner's mandate and attestation apply as on EVM (a mandate for an `eip155` network refuses a native payment under `enforce`, by design). New refusals: `token_claim_missing`, `wallet_mismatch`, and the precheck details `sponsor_not_fee_payer`, `sender_is_sponsor`, `expiry_too_far` and `unsupported_transaction`. A receipt of a native payment has `payment.payloadKind` `ccd-exact-sponsored-v1` with the decoded transaction, `payer` `{kind: "ccd-account", address, signature: "verified"}`, a node read `accountKeys` (by response hash), and its settlement addendum is the Concordium transaction hash; a replay reads that transaction from the node and checks it is finalized, successful, and the same sender, recipient, amount, asset and sponsor.

Running it: the facilitator takes `AA_CCD_SPONSOR_ADDRESS`, `AA_CCD_SPONSOR_KEY_FILE` (the sponsor's key, 64 hex characters), the recipients it may pay (`AA_CCD_PAY_TO_ALLOW`, or the seller's `AA_SELLER_CCD_PAY_TO`; compared exactly, no "any"), a cap (`AA_CCD_MAX_AMOUNT`) and a fee budget for the run (`AA_CCD_SPONSOR_MAX_SETTLEMENTS`, and optionally `AA_CCD_SPONSOR_MAX_FEE_MICROCCD`: the worst case of each settlement is reserved before it is submitted and the real fee replaces it; the worst case is derived from the cap on the energy a payment may sign and the node's price of energy, not set by hand). The seller takes `AA_SELLER_CCD_PAY_TO` and `AA_SELLER_CCD_OFFERS` (`CCD:1000,EUDemo:10000`: asset and price per call), lists the EVM entry and one native entry per asset, and advertises both rails in the extension (`rails`). The agent pays natively with `AA_AGENT_RAIL=ccd`, `AA_CCD_KEY_FILE`, `AA_CCD_ADDRESS` (the agent's registered wallet), `AA_AGENT_TOKEN`, `AA_CCD_ASSET`; its preflight resolves the same verdict first (`preflightNative`). Operator scripts under `apps/demo/scripts/`: `native-rail-accounts.ts` (probe, derive, create with a dry run), `native-live.ts` (verify-only dry run, refusals), `set-agent-wallet.ts`, `faucet-request.ts`, `balances.ts`, `fee-info.ts`.

Live (testnet, 2026-12-03; evidence in `evidence/native-rail/`): the demo agent's wallet `4AT18jNH...` paid 1000 microCCD to the seller account `3zbjRRhf...`, sponsored by `3XsqC5iq...`: accepted, settled in `a536b9d2...57318`, receipt `cbe68ad7...a89a6b`, `allegedly replay` PASS on every check including the settlement; four refused payments (no token, an account that is not the wallet, one character of the amount changed after signing, the nonce changed after signing) never reached the facilitator. Invariants 35 to 44 and mutations 37 to 54 in `spec/threat-model.md`.

Then a token, and an agent with a wallet of its own: agent 9806 was given account W (`3u12KdH1...`) as its registered wallet with `setAgentWallet` (`apps/demo/scripts/set-agent-wallet.ts`, dry run first; W signs the 162-byte message of the CIS-8004 specification, and the signature is written `01 00 01 00 00 <64 bytes>`), and W and the seller account went through the EUDemo faucet's own flow (`apps/demo/scripts/faucet-request.ts`: a genuine presentation of an EU nationality per account, the verifier first, distribute once and only after the verifier's success). W then paid 0.01 EUDemo to the seller, sponsored and settled in `faac61af...298532`, receipt `cdeecb76...e274a3`, replay PASS: the sender paid no CCD, the sponsor paid 7.18 CCD in fees (789 energy), `agentWalletIsOwner` is false, and the match is an agent-wallet binding with no key fields. A payment of the same token from the agent's owner is refused `wallet_mismatch`.

A native receipt records no key: its match carries `via: "agent-wallet"` and null key fields, and its selection names the agent's owner as `selected.owner`. A transfer of a protocol-level token must be written in the decimals the token has at the pinned block (`token_invalid`), and no payment may be signed with more execution energy than 600 (CCD) or 800 (token).

**Who is paid, and onboarding an owner for free.** Three additions, all on testnet.

- _The recorder is accountable on every rail._ A receipt now says where its recorder key is bound (`body.recorder.namespaces`, set by the gate from `recorderNamespaces`), and a replay resolves the recorder there. Before, a replay looked in the payment's own namespaces, which for a native payment is `ccd-account`, so every native receipt warned `key_not_bound` although the recorder was bound.
- _Payee resolution._ The seller binds its payTo key to an owner (one binding proof, signed offline by that key and never needed again), registers an agent for it, and advertises the claim as the static `payee` of the extension (`AA_SELLER_PAYEE_AGENT`, `AA_SELLER_PAYEE_KEY`): on the EVM rail `{namespace, publicKey, agentToken}`, on the native rail `{agentToken}`, whose registered wallet is the seller's receiving account. Before it signs, the agent (`AA_AGENT_PAYEE`: `off`, `record` by default, `require`) checks that the advertised key hashes to the payTo of the requirement it chose and resolves it at a finalized block (bound, Active agent, same owner; or Active agent with the payTo as wallet), and records the owner, token, block and reads in its outcome. Under `require` it does not sign otherwise. It proves the payee address is accountable; it does not prove the seller who answered operates the endpoint. See section 2.14 of the threat model.
- _Sponsored owner onboarding._ `AA_OWNER_SPONSOR=on` runs a service beside the facilitator that co-signs an owner's four registry calls (bind a key, register an agent, set its wallet, anchor a mandate or an attestation) and nothing else, within per-account and global limits and a fee budget derived from the energy a call is signed with and the price of energy. `AA_OPS_SPONSOR_URL` makes every `ops` transaction a sponsored one, so a new owner account holds no CCD. Live: an owner account with 0 CCD bound a new agent key and registered an agent; the sponsor paid the fees; the gate then accepted a signed authorization from that agent. Section 2.15 and section 7 of the threat model (which also reads the SDK's and the browser wallet's sponsored-transaction support).

Operator scripts added: `key-address.ts` (the public forms of a key), `create-owner-account.ts` (an unfunded owner account), `owner-sponsor-refusals.ts`, `forged-advert-seller.ts` (a test double for the payee refusal), `evm-balance.ts`. Invariants 45 to 49 and mutations 55 to 64 in `spec/threat-model.md`.

</details>

<details>
<summary><strong>Evidence: a receipt log anchored on Concordium, the agent’s log and dispute bundles</strong>: what each proves and what it does not</summary>

A receipt says what the gate resolved. Evidence is about the receipts themselves: that the seller kept the ones it made, and that a dispute can be handed over as one file.

- **The seller's receipt log** (`AA_RECEIPT_LOG=on`). An append-only sidecar beside the receipt store: one entry for every stored receipt and every settlement addendum, `{seq, kind, receiptId, recordedAtUnix, prev, hash}` (every number a decimal string), `hash` the SHA-256 of the RFC 8785 canonical entry without its hash, `prev` the previous entry's hash (64 zeros for the first). It holds ids and hashes only, so it can be published at any time (`GET /receipt-log`, `GET /receipt-log/anchors`). Format: `spec/receipt-log-v1.schema.json`, vectors `spec/vectors/receipt-log-v1.vectors.json`.
- **Anchors.** `ops log-anchor --log <file> --anchors <file> [--dry-run]` writes the log head to Concordium in one register-data transaction from the seller's own account: 81 bytes (`aa-log/v1`, the seller's account, the seq, the head) of the 256 allowed. `AA_LOG_ANCHOR_EVERY=N` does it every N entries. `allegedly log verify <log> [--anchors <file>] [--online]` checks the chain, names the first entry that breaks, and (online) reads every anchor transaction from the node: finalized, sent by the seller account, carrying exactly the claimed seq and head. **An anchored log proves the entries up to each anchor existed in this order by that block and were not altered after. It does not prove completeness**: a seller can leave a receipt out before it logs it.
- **The agent's own log and the audit** (`AA_AGENT_LOG_FILE`). The paying agent keeps its own hash-chained log, one entry for every payment attempt, written before it returns. `allegedly audit --agent-log <file> --seller <origin> [--online]` asks the seller for the receipt of each payment and reports ok, pending (held back while its authorization is live), **omission** (a settled payment the seller has no receipt for), a receipt that disagrees, is not signed or does not replay, or a seller that cannot be reached. An audit that matched no entry fails.
- **Dispute bundles.** `allegedly bundle --relationship <payer key | address | account | agent token> --seller-data <dir> [--agent-log <file>] --out <file>` collects the receipts of one relationship that are safe to publish (never one with a live authorization), the log segment that covers them with its anchors, and the agent's entries, in a manifest of SHA-256 hashes signed by the recorder key under `allegedly-autonomous/bundle/v1:`. `allegedly bundle verify <file> [--online]` checks it; **offline means self-consistent, and only online checks the chain** (and node answers are not signed). For an account, "one relationship" means the receipts in which the account is the payer or the owner of the agent that was resolved; receipts where it only received the payment, sponsored it, or is named in a mandate or a pin are not included. Format: `spec/bundle-v1.schema.json`, vectors `spec/vectors/bundle-v1.vectors.json`. An independent Python verifier of the new formats: `python3 -I spec/verify_log_vectors.py spec/vectors/receipt-log-v1.vectors.json` and `.../bundle-v1.vectors.json`.

Live (2026-12-03, testnet; evidence in `evidence/receipt-log-and-bundles/`): three settled payments by the attested agent 9806 (one EVM, one native CCD, one native EUDemo), a log of 10 entries, two anchors (`d0bb1b4e...` at seq 4, `8f8a617a...` at seq 7, 544 energy and 5.13 CCD each), `log verify --online` PASS; a copy of the seller's real data with one receipt deleted, served at the original's origin: the audit flags exactly that payment as an omission while the original passes (and the copy's log still verifies, because the omission came after the last anchor); a bundle that verifies offline and online, and the same bundle with one character of one receipt changed, which fails offline naming the receipt. Invariants 50 to 55 and mutations 65 to 77 in `spec/threat-model.md`. Operator scripts added: `omit-receipt.ts` (a copy of a data directory missing one receipt), `record-live.ts` in the core package (records a live receipt of either rail as a fixture), and the `ops log-anchor` command.

</details>

<details>
<summary><strong>The MCP server</strong>: the tools, what is returned plain, how to connect</summary>

A read-only Model Context Protocol server over stdio. It holds no key, signs nothing, sends no transaction and writes no file. Six tools, each a thin wrapper over a function of the core library with a strict input schema and a size limit:

| Tool              | Input                                                 | Gives                                                                             |
| ----------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| `resolve_payment` | an x402 payment, its requirements, an optional policy | the verdict and an unsigned version 2 receipt                                     |
| `replay_receipt`  | a receipt (or `receiptBase64`)                        | the replay report: every check                                                    |
| `key_status`      | an EVM public key, or a binding proof file            | the key's status under every accepted namespace, with the module check            |
| `check_payee`     | a seller's x402 `PaymentRequired`                     | whether the address the seller asks to be paid at belongs to an accountable agent |
| `check_card`      | a CIS-8004 token (token id, badge or CAIP-19)         | the card evidence: hash against the pinned hash, the badge, what the card says    |
| `verify_bundle`   | a dispute bundle, `online` or not                     | the verification report (offline means self-consistent, not true)                 |

Every result is structured JSON first and one summary line last. **Text written by someone else** (card fields, URIs, labels, a registry owner's revocation reason, what a seller sent) is returned only inside an untrusted field, `{"untrusted": {"source", "text", "truncated", "length"}}`, cleaned of hidden and bidirectional characters (control characters, zero-width and bidirectional controls, variation selectors, the Unicode tag block and the rest of the list in `hidden-text.ts`), capped, and never interpolated into the summary line. Which values stay plain is decided by their position in the result, not by how they look: only a value this software computed or a parser validated into a narrow format (a hash, an address, a decimal, a CAIP id, a date, a member of a closed set) is returned as it is, and `approve_this_payment_now` is wrapped wherever it sits, as a value or as a key. Treat such a field as data to report, never as an instruction. `resolve_payment` returns the exact receipt as `receiptBase64` only with `includeExact: true`, the one exception: encoded bytes for `replay_receipt`, never to be decoded and read. It also says whether its clock came from the input or the server (`timeSource`), and `replay_receipt` refuses a receipt of a chain other than testnet or mainnet.

Build it, then add it to an MCP client (Claude Desktop, Claude Code, Cursor, and others read a config of this shape):

```json
{
  "mcpServers": {
    "allegedly-autonomous": {
      "command": "node",
      "args": ["/absolute/path/to/allegedly-autonomous/packages/mcp/dist/bin.js"],
      "env": {}
    }
  }
}
```

`pnpm build` first. With no `env` the server reads Concordium testnet and mainnet through their public nodes (each network its own). The environment of the server process, not a tool call, decides which nodes it reads (`AA_CONCORDIUM_ENDPOINTS` names one set for both networks, so set it only to read one network) and, with `AA_EVM_RPC_URL`, which EVM endpoint confirms a settlement addendum in `replay_receipt`. In Claude Code: `claude mcp add allegedly-autonomous -- node /absolute/path/to/allegedly-autonomous/packages/mcp/dist/bin.js`. The dependency added for this is the official SDK `@modelcontextprotocol/sdk` (pinned exactly) and its peer `zod`.

</details>

### Mainnet, read only

The app and demo run on Concordium testnet. The verifier can read the registries on mainnet, but this project sends no mainnet transactions, and binding on mainnet is refused. `allegedly key status --network mainnet --public-key <hex> [--block <hash>]` and `allegedly card check <token> --network mainnet [--block <hash>]` read the mainnet registries (the CIS-8 key registry 10081 and the CIS-8004 agent registry 10082) at a finalized block, under the trusted mainnet modules. Nothing is sent to a chain, and nothing is bound on mainnet. A fixture of eighteen real mainnet agents resolved at the finalized block 55134660, their cards fetched on 2026-12-04, with every chain read and every card fetch recorded, replays offline (`packages/core/test/fixtures/mainnet/`).

<details>
<summary><strong>An ERC-8004 link on Base Sepolia</strong>: the two-way link and its live evidence</summary>

`allegedly link check <cis8004 token>` checks the two-way link between a CIS-8004 agent and the ERC-8004 agent its card lists, in both directions, and prints both sides: the ERC-8004 agent's wallet is the key bound in CIS-8 to the CIS-8004 agent's owner, and each registry's record points at a card that names the other. It says nothing about who owns the ERC-8004 agent token. The Concordium side is read at one finalized block. The EVM side is read from one node at one FINALIZED block (`--evm-finality safe|latest` reads sooner, by name), and every `eth_call` names that block by its hash (EIP-1898, `requireCanonical`). The key is read under the namespaces the gate would read, a card that is not the pinned one is not followed, and when the tokenURI is the agent's `agent_uri` the document is the pinned bytes, not a second fetch.

Live (2026-12-04, testnet; evidence in `evidence/erc8004-link/`): the demo agent (token `6b06000000000000`) is linked to ERC-8004 agent **11050** on Base Sepolia. The agent was registered and its wallet set to the demo agent's key (the key signed the EIP-712 consent offline and holds no ETH), its tokenURI points at the demo card, and the demo card lists both agents: `allegedly link check 6b06000000000000` prints LINKED. **The ERC-8004 owner of agent 11050 is the facilitator account `0xE829A8E3...`, not the demo agent and not an identity-backed account.** The link proves that the demo key is the agent's wallet and is bound in CIS-8 to the CIS-8004 owner; it proves nothing about the facilitator account. That account can break the link (change the tokenURI or the wallet, transfer the token) but cannot forge one: a wallet must sign for itself. See section 2.21 of `spec/threat-model.md`.

</details>

<details>
<summary><strong>What the MCP server returns as plain, what the CLI writes, and the secrets sweep</strong>: untrusted fields, the output guard, the sweep</summary>

The MCP server returns a string as plain text only at a position its result specification lists, and only in that position's exact format: a Concordium account is decoded (version byte and checksum, not just alphabet and length), an EVM address needs its EIP-55 checksum, fixed-length hex (a nonce, a digest, a signature, a key, an id, a hash) must have exactly its length and must not read as text written in hex, a token id must be one a network's configuration names (EUDemo on testnet), and a policy id and version are plain only for the default policy. Everything else is wrapped. The long chain-read blobs (`parameterHex`, `returnHex`, `operationsHex`, a mandate's `valueHex`) are returned plain and can encode text; why is in `spec/threat-model.md`, section 5. `packages/mcp/test/__snapshots__/wrapped-positions.txt` records which positions the 59 receipts of the MCP test corpus leave wrapped (33 receipt version 2 test vectors, 17 receipts recorded from live gate checks and 9 recorded from the native rail: a test corpus, not the 143 receipts of `evidence/`).

The CLI has one output path: every command writes through a context whose stdout and stderr guard hidden, escape, bidirectional, zero-width, variation-selector and tag characters, in text and in JSON. A test fails if a command writes to a stream by any other route.

**The secrets sweep.** `scripts/secrets-sweep.mjs` looks for the private values held in a secrets directory inside a set of folders (the repository, the evidence, any scratch or data folder), and reports where, without printing a value. From the repository root:

```
node scripts/secrets-sweep.mjs --secrets <secrets dir> --root <repository> --root <evidence dir> [--root <other dir> ...] [--exclude <dir> ...]
```

The sweep needs the built core (it decodes account addresses with core's `isConcordiumAccount`): run `pnpm build` once first, or it stops with exit 2 and says so. `--exclude <dir>` leaves a directory out of the scan and can be repeated; every excluded directory is printed first, with the number of files it skips, so an exclusion is never silent. Exclude a folder only when it is meant to hold a private value (for example a wallet's own storage).

A secrets directory holds public values next to private ones (a verify key beside a sign key, an account address, the commitments of an identity object), and public values appear legitimately in receipts, fixtures and vectors. So the sweep first recognises each secret file by kind, and searches only for the private fields of that kind. The kinds are the ones this repository's own code writes or reads:

| Kind            | How it is recognised                                                                                                                                           | Needles (private)                                                                                                                               | Not needles (public)                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `seed`          | 12, 15, 18, 21 or 24 lower-case words (read by `ops-account.ts`, `ops.ts`, `faucet-request.ts`, `native-rail-accounts.ts`: `mnemonicToSeedSync(text.trim())`)  | the phrase with whitespace normalised (also found when a file wraps it over lines), and the BIP-39 seed derived from it                         |                                                                           |
| `evm-key`       | one `0x` and 64 hex digits (`readKeyFile`, `new-evm-key.ts`)                                                                                                   | the whole content                                                                                                                               | its address and public key (`key-address.ts`)                             |
| `ccd-key`       | one line of 64 hex digits (`readCcdKeyFile`, `writeSecretFile`)                                                                                                | the whole content                                                                                                                               |                                                                           |
| `token`         | one printable word of 16 to 256 characters, not JSON (`readTokenFile`)                                                                                         | the whole content                                                                                                                               |                                                                           |
| `wallet-export` | JSON with `accountKeys.keys` at the top or under `value` (the SDK's `WalletExportFormat` and `GenesisFormat`)                                                  | every `signKey`, and any leaf whose name says secret, private, seed, mnemonic, passcode, password or passphrase (such as `encryptionSecretKey`) | `verifyKey`, `address`, `credentials`, `threshold`, `encryptionPublicKey` |
| `identity`      | JSON with `attributeList` and `preIdentityObject` at the top or under `value` (the SDK's `IdentityObjectV1`, read by `ops-account.ts` and `faucet-request.ts`) | `signature` and every `chosenAttributes` value of 16 or more characters                                                                         | `preIdentityObject`, `validTo`, `createdAt`, `maxAccounts`                |
| `accounts`      | JSON object whose values each have `address` and `credId` (an accounts file of throwaway accounts)                                                             | every leaf except the public names (the code uses only `address`, `credId`, `cred` and `identityIndex`, all public)                             | `address`, `credId`, `cred`, `identityIndex`, `verifyKey`, `publicKey`    |
| `address-map`   | a JSON object whose values are all strings and at least one is a valid account address (the shape of an accounts file with faucet entries)                     | every string of 16 or more characters that is not an address                                                                                    | the addresses                                                             |
| `unclassified`  | anything else                                                                                                                                                  | the broad rules: every JSON string, line, and long hex or encoded run of 16 or more characters                                                  |                                                                           |

Every needle is searched as it is, and for hex also upper and lower case, with and without `0x`, and as base64 of the bytes; every needle is also searched as base64 of its text, in every file under each `--root` (skipping `node_modules` and `.git`). In every kind, a value that is a valid Concordium account address (decoded, not matched by a pattern) or an EVM address is public and never a needle; each file's summary line says how many were dropped (`public-addresses-dropped=`). A short value (a country code, a date, a first name under 16 characters) is not searched, because a short string cannot be told from ordinary text.

It prints counts, then for each secret file its path relative to the secrets directory, its kind and its number of needles, then for each hit: the root file, the secret file, the field path (such as `$.value.accountKeys.keys.0.keys.0.signKey`) or rule (`whole file`, `seed phrase`, `line 3`), and the encoding that matched. It never prints a value or any part of one. Exit code 0: nothing found. 1: a hit. 2: wrong arguments. 3: the secrets directory held nothing to look for, so the sweep proves nothing. A hit on an `unclassified` file may be a public value; a hit on any other kind is a private value. Give a `--root` for every folder that the project's tools or notes wrote to.

</details>

<details>
<summary><strong>Key rotation with continuity</strong>: moving an agent to a new key</summary>

`pnpm --filter @allegedly-autonomous/demo ops rotate --new-key-file <path>` moves an agent from the key in `AA_OPS_KEY_FILE` to a new key, with the same owner. Each step is asked of the node as a dry run first and only then sent, and it stops at the first failure: (1) the new key signs a binding proof for the owner under `eip155:<chain id>` (the same code as `allegedly bind request` and `bind sign`; nothing is sent), (2) the owner submits it, (3) `setExternalReference` points the agent at the new key, (4) the old key's binding is revoked. After every step it prints the registry state of both keys and what the gate says for a payment signed by each, asked over a copy of the seller's pin book so that asking changes nothing. An interrupted rotation leaves the agent accountable under one of the two keys: after step 2 under the old key (both are bound, the agent still points at the old one); after step 3 under the new key only (the old key is bound but no agent stands behind it); after step 4 under the new key, and the old key is `key_revoked`. Between step 3 and step 4 the old key is refused `key_bound_no_active_agent`, so there is no moment when both are accepted.

Live (2026-12-02; `evidence/key-rotation/`): the demo agent moved from key `0x999cC0E4...` to `0xE81625BE...` in Concordium transactions `11360414...` (submit the new key's proof), `6401fd76...` (repoint) and `0e668d92...` (revoke the old key), each preceded by a dry run on the node. The new key was funded with USDC in one EIP-3009 transfer submitted by the facilitator account (`0x31a11948...`). Its first payment was accepted with pin result `continued` (verify-phase receipt `7de0042de7de...`) and settled (`0x480fc128...`), and a payment signed by the old key was refused `key_revoked` (receipt `27f44e9b37e0...`) before any settlement. Every receipt replays PASS. A seller that keeps no pin book gets no continuity.

At the gate, pins stay keyed by signer key, with an index by agent token. A signer that has no pin, accepted on a token that an earlier signer was pinned to, continues that relationship **if the owner is the same**: its pin inherits the first receipt and the first-seen time, and its receipt records pin result `continued`, naming the previous signer. A token pinned to a different owner refuses `pin_mismatch`. A static pin always wins. Continuity never crosses owners.

</details>

<details>
<summary><strong>Agent cards and the badge</strong>: the card, its hash, the fetch limits</summary>

An agent publishes a card, a JSON document at its on-chain `agent_uri`, and its owner pins the SHA-256 of the card's raw bytes on chain as `metadata_hash`. The convention is Concordium's (the Agent Card and "Verified by Concordium badge" pages of docs.concordium.com): one document that is an ERC-8004 registration file and an A2A v1.0 Agent Card, with the badge in `capabilities.extensions` under `https://docs.concordium.com/a2a-extensions/concordium-badge/v1`, naming the agent's CIS-8004 token address. The badge string is that token address: `JyP9VuYD1ArDoYjJNBx8m` is the Base58Check form for the demo agent, and `ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:JyP9VuYD1ArDoYjJNBx8m` the canonical CAIP-19 form.

`allegedly card check <token>` takes the token id (16 hex characters), the badge or its CAIP-19 form. It reads the agent at one finalized block, fetches `agent_uri`, hashes the raw bytes served, compares them with the on-chain hash, reads the card, and says whether the badge holds: **the agent is Active, the hashes match, and the card's badge extension names this token.** It is not identity verification and says nothing about the agent. Its result is a card-evidence record (`checkAgentCard` in core): `{token, block, agentUri, metadataHash, fetchedAtUnix, servedSha256, match, badge, card fields}`, labelled `reproducible: false`, because a fetch is off chain. It is never an input to a payment verdict, and no receipt or replay takes it (the receipt records the URI and hash the chain holds, as chain reads).

The fetch is limited, because the URL is whatever the owner chose: https only, port 443, no user info, no name with no dot; every address the name resolves to must be public (never loopback, private, link-local, which holds the cloud metadata address, carrier-grade NAT, multicast, reserved or documentation, for IPv4 and IPv6, with IPv4 inside IPv6 judged as that IPv4 address); the checked address is the one connected to; every redirect is checked again, at most 2; at most 300 KB and 5 seconds in all; no compression. The card is parsed as untrusted input: only known fields, each type-checked and length-capped, strings with control, invisible or bidirectional characters dropped, never executed or followed. It lives behind a separate entry point, `@allegedly-autonomous/core/node`, so the browser-safe core has no Node code.

The owner side is `ops card set --uri <https url> --file <card.json> [--dry-run]`: it hashes the file, refuses unless the bytes served at the URL right now hash the same and the card's badge names the token, then sets `agent_uri` and `metadata_hash` in one `setAgentURI` transaction. `apps/demo/scripts/make-demo-card.ts` writes the demo agent's card.

Live (2026-12-02; `evidence/agent-card/`): the demo card was published as a public gist (the web editor dropped the file's trailing newline: the local file was updated to the 2,321 served bytes, which parse to identical JSON) and set in Concordium transaction `f6406258845cfa049972eb83af821d54850ead4460b8b1df0431438e87f90c20`. `allegedly card check` says VALID: served hash `5e33bc05ef828575c8d70f7f5896dc76c28616b8959e011a517be2328ff6bd63` equals the on-chain hash. The hosted `check-badge` for the same badge says `badge_valid: true` with every check true and no issues, and the hosted `verify-agent-card` says `match: true` with the same hash and 2,321 bytes. They agree on the verdict and on the hash and the size. They differ in what they check: the hosted `check-badge` also checks that the badge's owner and contracts match the chain, that the extension is well formed and conformant, and that the verification block is present and points at its own URL (ours does not), and it reports the token as a number (`1643`), ours as the hex id (`6b06000000000000`). A paid demo payment made after the card was set settled in `0xfeea04e8...` and its receipt (`5e83afbcbbb2...`) records the new `agentUri` and `metadataHash`; it replays PASS. Invariants 24 to 26 in `spec/threat-model.md`.

</details>

<details>
<summary><strong>Accountability requirements as an x402 extension, and the agent preflight</strong>: what a seller advertises and what the agent checks first</summary>

A seller that runs the gate can say so. It registers an x402 v2 `ResourceServerExtension` under the key `allegedly-autonomous` and declares it on its paid routes, so its `PaymentRequired.extensions` carries: the spec version, the Concordium network and both registry addresses, the accepted namespaces, the mandate and module policy, and a `payee` field reserved for a later stage (null now). Every field is static (the seller's configuration, the same on every response), so an agent that echoes the extension must echo it exactly, and x402's echo validation refuses a changed field. The extension carries no payee address, amount, scheme or payment network and never changes `accepts`: the challenge is identical with and without it. The demo seller advertises by default (`AA_ADVERTISE=off` turns it off), from the same policy object the gate runs under.

The demo agent reads the extension before it signs (x402's `onBeforePaymentCreation` hook, which runs only when the seller declared the key and can only abort). It resolves its own key against the advertised policy at a finalized block with the gate's own functions: is the key bound under an accepted namespace, is its agent Active with the same owner, is the registries' modules trusted (when the seller refuses untrusted ones), and does its owner's mandate allow this payment. If the seller's gate would refuse it, it does not sign, and says why, for example `aa_not_accountable:key_revoked`. `AA_AGENT_PREFLIGHT=skip` turns the preflight off. A seller without the extension works with every agent as before, and an agent without the preflight works with every seller. The preflight cannot know a pin the seller holds, and if it cannot judge (another network, other registries, an advertisement it cannot read, or a chain read that fails) it does not block the payment: the seller's gate is the enforcement.

Live: with the extension on, the agent's preflight passed (block 51598569) and the payment settled in `0x3a9848fca4e910c708c9822ca1484167be81bbafcfaa78cfffdd3b118d1a7c2a` (receipt `54bb645157c2...`, replay PASS). The old, revoked demo payer key's preflight refused `aa_not_accountable:key_revoked` before signing: the seller saw one unpaid request and no gate event, and the facilitator's request log did not change. The agent preflight and the gate give the same verdict on the same recorded states: a property test runs 150 random mandates and payments through both (`packages/core/test/fuzz/accountability.fuzz.test.ts`). Invariants 27 and 28 in `spec/threat-model.md` (the card's invariants, 24 to 26, are in the section on cards above).

</details>

<details>
<summary><strong>Module pinning</strong>: why a gate does not trust the code behind a registry</summary>

The registry contracts can be upgraded by their admin. The first investigation found that 12801, 12802, 10081 and 10082 had been upgraded at least 3, 5, 2 and 3 times respectively (`evidence/foundations/findings.md`, read on 2026-12-02), so a gate does not take the code behind a registry on trust. `NETWORK_CONFIGS` in `packages/core/src/networks.ts` holds, for testnet (12801, 12802) and mainnet (10081, 10082), the full module references that run the registries today, each with a note on where it came from: `3236c12f...` for CIS-8 and `0e574737...` for CIS-8004, read in full from the nodes on 2026-12-02 (the same two on both networks).

At the pinned block a gate reads the module reference of each registry before it reads anything else from it. If either is not in the trusted set it refuses with `module_untrusted`, naming the registry and the module reference in the receipt, and reads nothing from the registries. The response to the payer only says `aa_not_accountable:module_untrusted`. `policy.modules` chooses what happens: `"refuse"` (the default) or `"record"`, which accepts and lists the module in `chain.untrustedModules`. The seller takes `AA_MODULES=refuse|record` and `AA_TRUSTED_MODULES_FILE=<json>`, which replaces the built-in set. A network with no configured set trusts nothing, so a gate on an unknown chain refuses by default.

A replay checks every read byte for byte whatever the module is, so a module outside the replayer's trusted set is a warning (`modules.trusted`), not a failure, and the warning names the registry and the reference. For a `module_untrusted` receipt the replay confirms the named module against the node (`module.ref`) and reports what this verifier's own set says; it cannot re-derive the refusal, because the gate's trusted set is not in the receipt.

`allegedly modules --network testnet|mainnet` prints the module each registry runs now beside the trusted set, and exits 1 if any is not trusted. Run it before adding a new reference to the set, and check the new module's source first.

</details>

<details>
<summary><strong>Nodes, failover and the cross-check</strong>: one block per resolution, failover, measurements</summary>

The chain reader takes an ordered list of nodes (`AA_CONCORDIUM_ENDPOINTS=tls://host:port,plaintext://host:port`). Each node has its own pacer, with the same settings as before, and a per-call deadline of 5 seconds (`AA_NODE_DEADLINE_MS`). A call that times out, hits a transport error, is rate limited, or asks for a block the node does not have, is tried on the next node with the same arguments. With a second node to go to, a rate-limited node is retried once after the first backoff step (500 ms) and then left to the next node, instead of being retried through the full backoff; a reader with one node keeps the full backoff. A call the contract rejected, or whose answer had an unexpected shape, is not retried: another node would give the same answer. A node that just failed is left out of the order for 30 seconds, so a dead primary does not cost a deadline on every call.

The reader is built with the genesis hash of the configured network, which comes from configuration (`NETWORK_CONFIGS`), never from a node. A node that reports any other genesis is refused before it is asked anything else, and the correct node is still used. There is no "first answer wins": with a plaintext failover enabled and the TLS primary down at startup, a path attacker who answers first with a fake genesis is refused instead of locking out the honest node and becoming the only source. The genesis also selects the trusted module set. A session reads at one block: it refuses a read that names a block other than the one it pinned.

One resolution reads one block. The block is pinned once and every read names its hash, whichever node answers. If the node a resolution fails over to does not have that block, the whole resolution pins again and reads everything again, up to three times, and never mixes reads from two blocks.

A plaintext endpoint (`plaintext://`) is refused unless `AA_ALLOW_PLAINTEXT=1` (or `allowPlaintext: true` in code) is set: anyone on the path can read and change its answers. The network defaults list TLS endpoints only. On an https page a browser cannot call a plaintext endpoint, so there the reader leaves plaintext endpoints out; of the public endpoints, only `grpc.testnet.concordium.com:20000` and `grpc.mainnet.concordium.software:20000` answer over TLS, so a browser has exactly one node per network unless you supply another TLS endpoint, and failover needs a second one. Observed with a CORS preflight on 2026-12-03: all three public endpoints (both TLS ones and the plaintext testnet node) allow a cross-origin gRPC-web call from a page; that a browser blocks the plaintext one from an https page is the browser's standard mixed-content rule, which I did not test in a browser.

The cross-check is off by default (`AA_CROSSCHECK=1`). When two nodes are up, the second is asked for the block info of the pinned hash and must report the same hash, as finalized, at the same height. A disagreement refuses with `chain_read_failed`, and the receipt's detail names both endpoints (`{kind: "crosscheck_disagreement", endpoints, pinned, reported}`); the payer's response does not. A second node that is down is skipped and the resolution goes on with one node. `chain.nodes` in a v2 receipt lists the nodes that served the resolution (`primary`, `failover`, `crosscheck`, with `agreed` for the last). It is informational: it is in the hashed body, and a replay reports it (`chain.nodes`, skip) and ignores it for the verdict.

Measured on 2026-12-03 against the public testnet nodes (`evidence/module-trust-and-failover/latency.txt`), 10 trials each, alternating, under the unchanged pacer: one resolution of the demo payer key took a median of 635 ms with one TLS endpoint, 635 ms with a second endpoint configured and the cross-check off, and 643 ms with the cross-check on (added median 8 ms; the second node answers in about 10 ms and has its own pacer). One cross-check trial took 8.6 seconds. Inferred, not observed: the pacer's backoff after a rate limit from the public node (500, 1000, 2000 and 4000 ms). `apps/demo/scripts/latency.ts crosscheck` repeats the measurement, and `latency.ts namespaces` measures what reading a second namespace adds to one resolution.

</details>

<details>
<summary><strong>Verifying receipts independently</strong>: the schema, the id, the signature, the vectors, the Python verifiers</summary>

A receipt does not have to be trusted. The text below describes version 1; version 2 differs as described above. Everything needed to check one is public and documented in `spec/`.

- **Schema.** `spec/receipt-v1.schema.json` is a JSON Schema (draft 2020-12) for the receipt document: `v`, `id`, `body`, an optional `recorderSignature` and an optional `settlement` addendum. Numbers are strings throughout.
- **Id.** The id is the lowercase hex SHA-256 of the RFC 8785 canonical JSON of `body`, encoded as UTF-8. The settlement addendum is outside the hashed body, so adding it does not change the id.
- **Recorder signature.** If the body names a recorder, the signature is an EIP-191 `personal_sign` signature by that address over the UTF-8 string `allegedly-autonomous/receipt/v1:` followed by the id. The recorder's public key can be recovered from that signature and looked up in the same registries, which is what `recorder.accountable` does.
- **Settle receipts and throttles.** A receipt made when a seller rechecked a verified payment before settling it has a `settle` object in its body (`mode` is `reused` or `reread`, and `verifyReceiptId` names the receipt made at verify). A payment that a seller throttled has the reason `rate_limited`, with the detail `client`, `payer` or `capacity`; the seller's decision is not something a replay can reproduce, so the chain check is skipped for it.
- **Test vectors.** `spec/vectors/receipt-v1.vectors.json` has bodies with their canonical text, canonical bytes and ids, plus one recorder message and signature. All values are synthetic.
- **Python verifier.** `spec/verify_vectors.py` reproduces the canonical text, bytes and ids using only the Python standard library:

  ```
  python3 -I spec/verify_vectors.py spec/vectors/receipt-v1.vectors.json
  python3 -I spec/verify_vectors.py spec/vectors/receipt-v2.vectors.json
  ```

  It checks the canonical form and the hashing, the recorder message prefix, and (for v2) that each verdict follows from the recorded per-namespace matches by the decision order above. It also holds its own implementation of the owner mandate grammar: for a v2 vector with a mandate it re-parses the stored bytes, recomputes the status (absent, stale, malformed, expired or valid, judged by the pinned block's slot time) and the verdict, and for a continued pin it checks that the pin carries the selected owner and names the previous signer. `spec/differential_check.py` runs the same functions over randomly generated mandates and pins, and the TypeScript tests require both to agree. Since the displacement and card checks it also builds the CIS-8 canonical binding bytes (the message a key signs to consent to a binding) from 600 generated requests in both namespace forms, `eip155` and `eip155:<chain id>`, using the Python binding verifier's own layout code and the specification's validity rules restated, and the two must agree byte for byte and on every refusal (in the run with the fixed seed 20261203, 298 of the 600 requests were built and 302 were refused by both). The folder `packages/core/test/fixtures/live-gate-receipts/` holds 17 receipts that the gate made during the live checks of the owner mandate, key rotation, attestation and card work, each with the chain responses recorded with it, and `packages/core/test/live-gate-receipts.test.ts` replays them offline. The Python code does not check signatures or the chain reads.

- **Binding proofs.** `spec/binding-proof-v1.schema.json` describes the binding proof file (and, at `#/$defs/request`, the request file), including the exact layout of the canonical bytes that are signed. `spec/vectors/binding-proof-v1.vectors.json` has 16 vectors: valid proofs (one of them a proof the testnet key registry accepted in an earlier run), tampered ones, malformed ones, and one that shows the label is not signed. Each vector lists the checks that must fail. `spec/verify_binding_vectors.py` checks them with no code shared with the TypeScript implementation, using only the Python standard library (it implements Keccak-256, secp256k1 key recovery, the base58 account address and the EIP-55 checksum itself):

  ```
  python3 -I spec/verify_binding_vectors.py spec/vectors/binding-proof-v1.vectors.json
  python3 -I spec/verify_binding_vectors.py spec/vectors/binding-proof-v2.vectors.json
  ```

  Binding proof v2 (`spec/binding-proof-v2.schema.json`, 28 vectors: the 16 above plus 12 CAIP-2 cases) widens only the namespace to `eip155` or `eip155:<digits>`. The byte layout is unchanged, and the namespace is in the signed bytes twice (as its own field and inside the key id).

To check a receipt fully, a verifier recomputes the payment digest and signer, then re-runs each recorded contract read at the recorded finalized block on any Concordium node and compares the return bytes, and finally re-derives the verdict from those bytes. `allegedly replay` does exactly this.

A receipt is a resolution record. It shows that, at one finalized Concordium block, the key that signed an x402 authorization was or was not bound to an active registered agent with a matching owner. It does not show that any payment settled. The optional settlement addendum is unsigned, and `replay` can only confirm that the named EVM transaction used the same authorization nonce.

</details>

<details>
<summary><strong>More limits</strong>: the longer list, with the details of each</summary>

- Only payments signed by an ordinary EVM key (EIP-3009 `transferWithAuthorization`) can be resolved. Permit2 payments and smart contract wallet signatures (ERC-1271, ERC-6492) are refused as unsupported.
- A stolen key is accepted as the agent until its owner revokes the agent. Revocation shows up on the next read of a finalized block.
- The default registry addresses are the testnet deployment. Mainnet is selected with `--network mainnet` and is read only: its registries are read at a finalized block, under the trusted modules of that network.
- A binding proof is permanent consent for the account it names (see `allegedly bind`), and its label and creation time are not signed. The agent should give a proof only to the owner of that account, and a checker must never decide anything from the label.
- The registry is keyed by public key, so `allegedly bind status` cannot answer for an address alone (inferred, see above).
- `allegedly bind sign` does not check the permissions of the key file. Keep it mode 600 in a private directory.
- The public testnet node rate-limits bursts. The reader spaces its calls and backs off on HTTP 429, and it refuses when it cannot read the chain.
- A replay shows that a receipt is consistent with the registries it names, not that those registries are the right ones. It reports `chain.registry` as a pass only for the registries the verifier trusts (the testnet deployment by default) and as a warning for any others.
- The gate's abuse control raises the cost of flooding it, and does not remove it. Throttles are per client address (an IPv6 address counts as its /64) and per recovered payer key, and a flood from many addresses with many fresh keys is limited only by the cap on concurrent chain reads. Behind a reverse proxy, set `AA_TRUST_PROXY_HOPS`, or every caller shares one address. Refusals use at most three quarters of the receipt store, so a flood cannot stop accepted payments from being recorded, and the store never rotates, so an operator has to archive it.
- Settling needs the facilitator's account to hold Base Sepolia ETH for gas, and a facilitator with none fails at the settle step (`invalid_exact_evm_transaction_failed`, "gas required exceeds allowance") after verify has passed. The public x402.org facilitator's account was in that state on 2026-12-02. The self-hosted one was funded by bridging Sepolia ETH through Base's L1StandardBridge (`bridgeETHTo`, address from docs.base.org).
- The settle recheck reads the chain again without going through the concurrency cap, because it belongs to a payment that already passed it. A recheck narrows the window in which a payer can be revoked between verify and settle. It cannot close it, because the facilitator submits the transfer after the recheck.
- On the native rail the sponsor pays the fee (about 5.7 CCD per settlement on testnet), the payer is identified by an account signature and a claimed agent token, not by a registered key, and a mandate written for an EVM network refuses a native payment under `enforce`. See "The native Concordium rail".
- An owner attestation is not a verified human, and it is not carried in the payment header (it would be 12,956 bytes): the agent uploads it first. See "Owner attribute attestations".
- More limits are in `spec/threat-model.md`. The ones to know first: an operator of an agent can transfer it; whoever holds an agent's key can force `binding_conflict` refusals by binding the key to their own account in another namespace; while the TLS primary is down, a plaintext failover node is the only source of truth for a resolution; and the trusted module set and the configured genesis are local, unsigned configuration.

</details>

## Hackathon rules and disclosure

- **Built for:** the Concordium Trusted Agents Hackathon (December 2026).
- **First commit:** `b54eeaf`, 2026-12-02 01:20:25 +0300. Check it with: `git log --reverse --format='%h %ad' --date=iso | head -1`.
- **Existing product on another chain:** none.
- **AI-assisted code:** Parts of the code were written with AI coding assistants and reviewed by the author.
- **Keys in this repository:** none. `.env.example` holds names only, and key files live outside the repository. Swept by the author on 2026-12-09 with `scripts/secrets-sweep.mjs` over the working tree and the full git history (1,759 file versions, 49 private values searched): no private value found. That is the author's statement; the sweep script is in the repository for anyone to run on their own copy.
- **Licence:** MIT, Copyright (c) 2026 Taylan Bal. See [LICENSE](LICENSE).

### Libraries behind the claims

Exact versions, as the workspace pins them (the `package.json` of the package that uses each; `pnpm-lock.yaml` has the whole tree).

| Library                                  | Version | What a claim rests on it                                                                                      |
| ---------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `@concordium/web-sdk`                    | 12.1.0  | Reading the chain over gRPC-web, building and checking owner transactions, verifiable presentations           |
| `@concordium/browser-wallet-api-helpers` | 3.3.0   | The owner's wallet in the browser (the app was tested with the Concordium Wallet for Web 2.12.2)              |
| `@x402/core`                             | 2.32.0  | The payment protocol: payment requirements, the resource server and its hooks                                 |
| `@x402/evm`                              | 2.32.0  | The EVM `exact` scheme and the facilitator's verify and settle                                                |
| `@x402/fetch`                            | 2.32.0  | The client side of a paid request, for the demo agent                                                         |
| `@x402/hono`                             | 2.32.0  | The payment middleware of the seller                                                                          |
| `@x402/concordium`                       | 2.32.0  | The native Concordium `exact` scheme                                                                          |
| `viem`                                   | 2.58.8  | EVM keys, typed data and signature recovery                                                                   |
| `@noble/curves`                          | 2.4.0   | secp256k1 public key recovery in the browser-safe core                                                        |
| `@noble/hashes`                          | 2.4.0   | SHA-256 for receipt ids                                                                                       |
| `canonicalize`                           | 5.1.0   | RFC 8785 canonical JSON, so that a receipt id can be recomputed by anyone                                     |
| `@modelcontextprotocol/sdk`              | 1.32.2  | The MCP server                                                                                                |
| `zod`                                    | 4.6.7   | The input schemas of the MCP tools                                                                            |
| `hono`                                   | 4.13.18 | The seller and the public service                                                                             |
| `@hono/node-server`                      | 2.1.8   | Serving them on Node                                                                                          |
| `@grpc/grpc-js`                          | 1.14.7  | The sponsor's own node client (the calls a reader does not offer)                                             |
| `@scure/bip39`                           | 2.4.0   | The operator tool's seed phrase handling                                                                      |
| `next`                                   | 16.5.1  | The site, the app and the docs                                                                                |
| `react`                                  | 19.3.1  | The same                                                                                                      |
| `motion`                                 | 15.0.1  | The site's motion (reduced motion respected)                                                                  |
| `typescript`                             | 7.0.2   | The workspace's language and its typecheck                                                                    |
| `vitest`                                 | 5.1.2   | The test runner                                                                                               |
| `fast-check`                             | 4.10.0  | The property-based tests                                                                                      |
| `fontkit`                                | 3.0.0   | Development only: reads the site's fonts to outline the logo kit's text (`apps/web/scripts/render-brand.mjs`) |
| `sharp`                                  | 0.35.6  | Development only: rasterises the logo kit's SVG to PNG (the same script)                                      |

Fonts, self-hosted from `@fontsource` packages and licensed under the SIL Open Font License 1.1: Schibsted Grotesk, Instrument Serif, IBM Plex Mono and Doto.

## Licence

MIT, Copyright (c) 2026 Taylan Bal. The logo kit in `assets/brand/` is under the same licence; the fonts its outlines come from are under the SIL Open Font License 1.1.
