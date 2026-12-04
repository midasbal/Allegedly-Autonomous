# Findings of the first testnet investigation (2026-12-02)

Before any of the code was written, a short investigation settled a list of unknowns by asking the Concordium testnet (and, read-only, Base Sepolia). This document states what it found, in the order the threat model cites it. The transactions it sent are in [transactions.md](transactions.md), each with its hash and an explorer link.

How to read it. **Observed** means the node or a service answered that way during the investigation. **Inferred** means reasoning from what was observed, or from a specification or source, that no run confirmed. The investigation used three throwaway accounts (A, B, C, created for it), one throwaway EVM key (K, address `0x15810359622813335C15af2B0692372b042D055C`) and a second throwaway key (K2); a fourth throwaway account (D) was created later, for the attestation checks. None of them is the demo agent or a demo key. Every contract call that could be asked of the node as a dry run was asked first.

## A proof is usable only by the account it names

_Question._ Could account B submit a binding proof that key K signed for account A?

_Observed._ No. A dry run in which B submitted K's proof for A was rejected with the contract error `-7100`, before anything was sent. The signed bytes of a CIS-8 binding contain the account, so a proof binds the key to the account it names and to no other account that holds the file. A proof signed for B was accepted in a dry run.

_Consequence for the wording._ A binding proof is permanent consent for the account it names: the wording "whoever holds the proof can bind the key" is wrong, and "the owner of that account can submit it" is right.

## Namespace conflict

_Question._ Can one EVM key be bound by different accounts under different namespaces, and what do the registries answer under each?

_Observed._

- The demo payer key was bound only under the bare namespace `eip155`. Under `eip155:84532`, `eip155:8453` and `eip155:1` the key-owner and agent lookups returned nothing. A lookup with the uncompressed form of the key returned the same record as the compressed form, so the contract normalises key encodings.
- With throwaway key K, account A bound it under bare `eip155` and registered an agent whose external reference is K; account B bound the same key under `eip155:84532` and registered another agent with the same external reference. Both succeeded. Read afterwards, each namespace answered with its own account and its own agent, both Active, at the same time. The hosted Agent Registry tool returned the same owners for the same namespaces.
- At the time, the testnet key registry held 529 keys (24 under bare `eip155`, 48 under `eip155:1`, 10 under `eip155:8453`, and others under `eip155:84532`); the mainnet key registry held 4,394 keys, none under bare `eip155`, 676 under `eip155:1` and 100 under `ethereum`. The CIS-8 specification names the namespace as CAIP-style, with `eip155:1` as its example, and never mentions the bare form.

_Inferred._ Namespaces are independent key identifiers, so a key bound under one is not displaced by a binding under another (observed for two namespaces, not tested for a third). Whoever holds a stolen key can bind it under any namespace, and the registry will not stop it; a gate that took the first namespace with a record would be steered by the order of its list. This justifies reading every accepted namespace, and a refusal named `binding_conflict` when accepted namespaces hold records of different owners.

## Operator authority and metadata limits

_Question._ What can an operator of an agent do, what are the limits of an agent's metadata, and where does metadata show on reads?

_Observed._

- Account A added B as an operator of its agent. As an operator, B was refused by the contract (`-7201`, "unauthorized") when it tried to set metadata, set the external reference, set the agent URI or revoke: asked as dry runs, and then sent for three of them, and rejected on chain each time. The agent stayed Active and its external reference did not change.
- An operator can transfer the token: a dry run succeeded (and it was not sent). By the specification a transfer clears the external reference and the agent wallet and keeps the metadata, so a new owner inherits whatever the old owner wrote.
- Metadata size: a key and its value together may be at most 486 bytes, for every key length tried (1, 5, 16 and 32 characters allowed values of 485, 481, 470 and 454 bytes). A 481-byte value was accepted on chain, a 482-byte value was rejected on chain with a code that is not in the specification.
- Metadata bytes: a value is rejected (`-7208`) if it holds a control byte (0 to 31 or 127) or one of `"` `&` `'` `<` `>` and the backtick. Bytes 128 to 255 are accepted. Two byte values (100 and 201) gave persistent node errors in the sweep and are unresolved; their neighbours are accepted. A JSON text is therefore refused, because of its double quotes. Keys of up to 200 characters were accepted; the key `agentWallet` is refused (`-7211`).
- Reads: `agentOf` returns the on-chain metadata including the values, `getMetadata(token, key)` returns one value, and the agent wallet is a separate field.

_Inferred._ The 486-byte total looks like it comes from a 512-byte limit on a contract log entry (the sum was constant across key lengths); the rejected bytes look like an HTML-safety filter. Neither was confirmed from source.

_Consequence._ An operator cannot widen an owner-written mandate, but a transfer, which an operator can make, changes the owner, so a mandate must name its owner and the gate must refuse it when the on-chain owner differs. A mandate must be plain text without quotes (or base64url) of about 470 bytes at most.

## Module history

_Question._ How often has the code behind the registries changed?

_Method._ A binary search for the first block that holds each registry instance, then thirteen samples from there to the investigation. Upgrades between two samples would be merged, so the counts are lower bounds.

_Observed._ The testnet key registry (instance 12801) ran at least 4 different modules, the testnet agent registry (12802) at least 6, the mainnet key registry (10081) at least 3 and the mainnet agent registry (10082) at least 4: that is at least 3, 5, 2 and 3 upgrades. The module the mainnet key registry runs now is the one the testnet key registry runs now, and the same holds for the agent registries. The documentation lists the initial modules of the two mainnet registries, which exist on mainnet only; the node, not the documentation, is current.

_Consequence._ Registry code is mutable by its administrator and has changed often. A gate must not take the code behind a registry on trust: it pins the module of each registry per network, and a receipt records the module reference of every read it made.

## A second node

_Question._ Is there a second public testnet node, to fail over to or to cross-check?

_Observed._ Besides the node the project uses (TLS, reached at `grpc.testnet.concordium.com:20000`), the host `node.testnet.concordium.com:20000` resolves to a different network block. It does not speak TLS (the handshake fails with a protocol error) and answers plaintext gRPC. It reports the same genesis block and the same protocol version, returned the same block hash at the same height, and a contract read at the same block returned an identical module and identical bytes. It answered block-info calls in 14 to 46 ms against 36 to 77 ms on the first. A community explorer's gRPC host refused connections on port 20000 and presented a default certificate on 443.

_Inferred._ Both nodes are run by the same organisation (same registered domain), on different infrastructure. The plaintext channel makes the second node good for availability and for cross-checking, and not an integrity witness by itself: an attacker on the path could alter its answers. A real quorum needs an independent, TLS-protected operator; none was found.

## Presentation binding

_Question._ What ties a verifiable presentation to an account, to a challenge and to a time, and can it be created headlessly and re-verified from chain reads?

_Observed, from the SDK's source and types (version 12.1.0)._ A presentation can be created without a browser (from the wallet seed and the stored identity object), and verified later from public data read from a node at a chosen block plus the network's cryptographic parameters.

_Observed, live (no transaction for the first part)._ The presentation names the credential as a DID containing the credential id, which equals the account's on-chain credential id. A presentation with no statement proves nothing about the challenge: changing the nonce, the resource id or the block hash in its context still verified. An identity with no attributes cannot prove an attribute statement.

_Observed, live, with an identity that has attributes (made-up test values), account D, and two presentations: an "over 18" range statement on the date of birth and a "document not expired" range statement on the document's expiry date. Nothing is revealed by either._

- Both verified at the pinned block, two ways (public data plus offline verify, and the SDK's verify-with-node), with the credential status Active. Run again 3.7 minutes later, the same public inputs gave the same result.
- Each of these single-field changes made verification fail, while the unchanged control verified in the same run: the nonce, the resource id, the context block hash, the statement, the credential id swapped for another account's, public data of another account, and the proof's own `created` time. A statement that is false for the holder could be created, and failed at verification. Reading public data at a block earlier than the credential's own block failed ("account or block not found"). All failures carry the same message, so which field failed is attributed (inferred) by the fact that each case changed exactly one field.
- Freshness is not enforced by verification: a presentation whose context block hash is a real block 200,000 blocks old verified, and so did one whose block hash is 32 random bytes that is no block. A verifier must check that the context block is real and recent.
- The credential's status is returned next to the result, not inside it: verification can succeed while the status is Expired, so a caller must require Active. By the SDK's source the status follows the slot time of the block used and the credential's validity months (read from source, not observed in the future).
- The weak-linking proof (the part meant to show that the presenter controls the account's keys) is empty in presentations made headlessly: the SDK has no function that produces it, and verification accepts an empty value and also an arbitrary hex value. So a presentation shows possession of the credential's secrets, which derive from the wallet seed, and does not show control of the account's signing keys.
- The "document not expired" statement states a constant lower bound, and so keeps verifying after the document expires; a verifier must compare the bound with its own date.

_Consequences._ An owner attribute policy is feasible and replayable at a pinned block. The gate must add what verification does not: require status Active, require a real and recent context block, derive the nonce from the agent's token address and the owner account so that a presentation cannot be moved to another agent, require the statement's bound to be at or after the seller's date, check that the credential's account is the agent's owner, and take control of the account from a different route (the owner writes the presentation's SHA-256 into its agent's metadata, which only the owner can do).

_Not tested._ Whether the Concordium browser wallet produces a non-empty weak-linking proof, and whether any other verifier (the hosted web3id verifier, the Rust SDK directly) checks it.

## The browser wallet's sponsored-transaction API

The wallet API helpers (version 3.3.0) define `sendSponsoredTransaction(account, transaction, schema?)`: the sponsor builds the header and signs first, then the wallet user signs as sender and submits. That is the reverse of the order in the official x402 scheme for Concordium (sender first). At the time it was observed only at the type level; the wallet version 2.12.2, read from its distributed extension code later (not driven), implements it (threat model, section 7).

## What this document does not hold

The scripts, the throwaway key files, the identity object and the made-up attribute values are not published. The transaction hashes and the on-chain facts above can each be read from a node.
