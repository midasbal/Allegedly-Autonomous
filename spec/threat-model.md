# Threat model

Version: Stage 1, pass 3 (2026-12-03). Scope: the resolver, the replay verifier, the accountability gate, the chain reader, the binding tools, receipts v1 and v2 (a draft), and the demo seller, facilitator and agent.

How to read the evidence. Every claim ends with a tag. **[test]** names a file and a test under `packages/`. **[live]** is a run against the live Concordium testnet or Base Sepolia, with the receipt id or transaction. **[stage0]** is a finding in the Stage 0 report (`~/aa-scratch/stage0/REPORT.md`, section named). **[inferred]** is reasoning that no run confirmed. Where a claim has only an **[inferred]** tag, treat it as a hypothesis.

## 1. What is being protected

| Asset                     | What it is                                                                                                                                                     | What protects it                                                                                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A1. What a receipt claims | "At one finalized Concordium block, the key that signed this x402 authorization was bound to an Active agent with the same owner." It is not proof of payment. | The id is the SHA-256 of the RFC 8785 body; every read is replayable byte for byte; the recorder signs the id; the verdict is a pure function of the recorded bytes (invariants 1 to 7, 13, 14). |
| A2. The owner binding     | The CIS-8 record that names an owner for an EVM key, and the CIS-8004 agent that points at it.                                                                 | Only the account a proof names can submit it; the gate refuses when owners differ (invariants 1, 3).                                                                                             |
| A3. The seller's funds    | The payments a seller receives, and the content it gives away.                                                                                                 | The gate refuses before the facilitator is asked (9); the authorization fixes the payee; a revoked or conflicted key does not pay (1, 3).                                                        |
| A4. The gas account       | The facilitator's key and its Base Sepolia ETH, which pays to settle.                                                                                          | A payee allow-list, an amount cap, loopback binding, an optional bearer token, one settlement at a time.                                                                                         |
| A5. The recorder key      | The key that signs receipts.                                                                                                                                   | It is its own key, separate from the payee key, and a signed receipt still has to replay: a signature does not make a false verdict true (invariants 6, 7).                                      |

Out of scope everywhere: compromise of the host or of the owner's Concordium wallet; the correctness of the Concordium and Base consensus, of the USDC contract and of the CIS-8 and CIS-8004 source beyond the module pinning below; side channels; a user who types `yes` to a binding summary they did not read.

## 2. Actors

### 2.1 A thief holding the agent's EVM key

**Can do.**

- Sign x402 authorizations as the agent. Until the owner revokes the agent, the gate accepts them. [test: `packages/core/test/decide-v2.test.ts`, "accountable: ..." cases accept by design.]
- Sign a binding request that names the thief's own account, and have the thief's account submit it. Under a different namespace than the owner's, this leaves the same key Active under two owners, and the gate then refuses every payment from that key as `binding_conflict`. That is an availability attack on the owner. [live: Stage 0 P1 bound key K under two accounts and two namespaces at once; the gate refused it, receipt `a9d262367e4848af74ca0d8257bbb3420c7109729de4410dbb4b89ccf2363875`. stage0: "P1. Namespace conflict".]
- Under the same namespace, a second registration displaced the first in earlier runs (the README's M0c note about a key "that had been displaced"). The thief's account then owns the key and the agent no longer matches: the gate refuses `owner_mismatch`. [inferred from that note; the displacement itself is as the README records it.]

**What stops it.**

- A payment from the thief but not from the key is refused: any change to a signed field changes the recovered signer. [test: `packages/core/test/fuzz/payment.fuzz.test.ts`, "any one signed field changed is refused, and the payer is never reported as the accountable original".]
- A thief cannot make payments accountable to the victim's account, because the thief's accepted payments need an Active agent of the same owner as the key (invariant 1).
- A thief cannot submit a proof the victim's key signed for the victim's account: only the named account can. [stage0: "Response to the correction": a dry run by account B of a proof K signed for A was rejected, `RejectedReceive` -7100.]

**Out of scope.** Stopping a thief before the owner notices. A revocation shows on the next read of a finalized block (see section 5).

### 2.2 A malicious or careless seller

**Can do.** Skip the gate; serve content without checking; set a lax policy (a wide `allowedNetworks`, `modules: "record"`, a trusted module set that names an unreviewed module); publish receipts that hold live authorizations; run a facilitator it does not control.

**What stops it.**

- A seller cannot make a receipt replay that does not follow from the chain: each read is recomputed and the verdict re-derived. [test: `packages/core/test/replay.test.ts`; `packages/core/test/receipt-v2.test.ts`, "a verdict that does not follow from the recorded reads".]
- The receipt listing holds back a receipt while its authorization could still be submitted. [test: invariant 10.]
- A careless policy is visible in the receipt: `policy.modules`, `policy.acceptNamespaces` and `chain.untrustedModules` are in the hashed body. [test: `packages/core/test/modules.test.ts`, "with \"record\" it accepts, and flags the untrusted module in the receipt".]

**Out of scope.** A seller that does not run the gate at all, or that chooses to trust a bad module. Receipts show what the gate did, not that a seller used it.

### 2.3 A malicious recorder

**Can do.** Sign any body; sign receipts only for payments it likes; withhold refusals; sign under a key that is not an agent.

**What stops it.**

- A signature does not change what replay finds: the reads are checked against the chain and the verdict is re-derived from their bytes, so a recorder cannot sign a false accept that replays. [test: `packages/core/test/failover.test.ts`, "a receipt with nodes replays: where the reads came from is informational and is not used for the verdict"; `packages/core/test/receipt-v2.test.ts`, "a verdict that does not follow from the recorded reads".]
- A v1 signature cannot be moved to a v2 receipt, or the other way (invariant 7).
- `recorder.accountable` reports whether the recorder's own key was an Active agent at the pinned block; a recorder that is not gets a warning. [live: receipt `cf5e1462...` replays `recorder.accountable` PASS; the unregistered recorder of the README's live example gets WARN.]

**Out of scope.** A recorder that withholds receipts. There is no append-only log of every receipt a seller made.

### 2.4 A lying node

**TLS endpoint.** A node a seller trusts over TLS may be compromised or may serve stale data.

**Can do.** Return false registry state, a false module reference, a false block, or no answer.

**What stops it.**

- A node that reports another genesis than the configured network's is refused. The genesis comes from configuration, never from a node (invariant 12). [test: invariant 12.]
- A false read is caught by replay on another node: the return bytes differ. [test: `packages/core/test/replay.test.ts`; the replay of every live receipt in `~/aa-evidence/stage1p2/` against the restored TLS endpoint.]
- With the cross-check on and two nodes up, the pinned block must be confirmed by the second node (invariant 16).
- A read from an untrusted module is not made at all under `modules: "refuse"` (invariant 5). A lying node can still report a trusted module reference for an untrusted one. [inferred; only a cross-check or a replay on another node catches that.]

**Plaintext endpoint.**

**Can do.** Everything the TLS case allows, and anyone on the path can read and change every answer.

**What stops it.**

- It is never used without `allowPlaintext` (invariant 11), never on an https page, and never a default.
- It is recorded in the receipt with its transport (`chain.nodes`, informational).

**Out of scope, stated plainly.** While the TLS primary is down, a plaintext failover node is the sole source of truth for a resolution, and a path attacker on it can make any key look accountable until the primary returns. Replay on the TLS node afterwards exposes it, but the seller has already served the payment. The only public second testnet endpoint is plaintext. [stage0: "P5b. A second node"; live: pass 2 endpoint probe.]

### 2.5 A network attacker

**Can do.** Drop, delay or replay traffic to the node, the facilitator, the seller or an EVM RPC; on plaintext paths, rewrite it.

**What stops it.**

- Against TLS nodes: it can only deny service, which the gate turns into a refusal (`chain_read_failed`, fail closed). [test: `packages/core/test/failover.test.ts`, "refuses chain_read_failed when every endpoint is down".]
- The genesis pin stops a path attacker who answers first with a fake genesis from locking out the honest node (invariant 12).
- The seller and the facilitator talk over loopback by default; a seller that exposes them needs its own TLS in front. [inferred from the defaults in `apps/demo/src/config.ts`; no test attacks the transport.]

**Out of scope.** Plaintext integrity (2.4); TLS interception with a CA the host trusts.

### 2.6 An operator of an agent (a CIS-8004 operator)

**Can do.** Not change the metadata, the external reference or the agent URI, and not revoke: all four are rejected with -7201. It can transfer the token (a dry run succeeded), which resets the owner and, by the spec, clears the external reference and wallet. [stage0: "P2. Operator authority and metadata limits".]

**What stops it.**

- After a transfer the agent no longer points at the key, so the gate refuses `key_bound_no_active_agent` until the new owner sets a reference (fail closed). [inferred from the stage0 observation and the spec; the transfer itself was not sent.]
- A reference to a key whose owner differs from the agent's owner is refused `owner_mismatch` (invariant 1). [test: `packages/core/test/decide-v2.test.ts`, "owner_mismatch: an Active key whose Active agent has another owner".]

**Out of scope.** An operator who is also the owner. Owner-written metadata (a mandate) is trusted as the owner's.

### 2.7 The registry admin (module upgrades)

**Can do.** Upgrade the code behind 12801, 12802, 10081 and 10082, so that a read means something else, or lies. The registries were upgraded two to five times each. [stage0: "c. Module history".]

**What stops it.**

- The gate reads the module reference at the pinned block before it reads anything else from a registry, and refuses `module_untrusted` when it is not in the trusted set (invariant 5).
- A replay warns (`modules.trusted`) when a module is outside the replayer's set; it still checks every read byte for byte. [test: invariant 17.]
- `allegedly modules` prints the current references so an upgrade is reviewed before it is trusted. [live: pass 2 check e, mainnet 10081 and 10082 against the trusted set.]

**Out of scope.** An admin who upgrades to a module an operator then adds to the trusted set without reading it. The trusted set is the operator's decision and is a local, unsigned file.

### 2.8 A malicious facilitator

**Can do.** Answer `/verify` and `/settle` falsely, so that a seller serves content for a payment that never settled; sit on an authorization until it expires; refuse to settle; spend or leak the gas account's key.

**What stops it.**

- A facilitator can only submit the authorization the payer signed: the payee, the amount and the validity window are signed. [test: `packages/core/test/payment.test.ts`; `packages/core/test/fuzz/payment.fuzz.test.ts`.]
- The gate refuses before the facilitator is asked, so a facilitator never sees a payment from a conflicted, revoked or untrusted-module key (invariant 9).
- The self-hosted facilitator settles only to an allow-listed payee and below an amount cap. [test: `apps/demo/test/facilitator-config.test.ts`.]
- A settlement can be checked afterwards: `replay --evm-rpc` confirms the token emitted `AuthorizationUsed` for the authorizer and nonce. [live: pass 1 check c, settle receipt `6bf248b1301f347d79e4f56bdb061864bf6da67687d76f6d969f0fc4b37de0a5`.]

**Out of scope.** A seller that serves before it has confirmed the settlement on chain. The x402 flow trusts the facilitator's reply, and so does the demo seller.

### 2.9 A stranger flooding the gate

**Can do.** Send many payments, valid or not, to spend the gate's node quota, its disk and its CPU.

**What stops it.**

- Per-client and per-payer token buckets; a cap on concurrent chain reads; a small receipt budget for refusals that cost nothing to cause; refusals can use at most three quarters of the store. [test: `apps/demo/test/seller.test.ts`, "answers 429 with Retry-After when a payer is over its allowance, and gives the first throttle a receipt" and "answers 429 to a client over its allowance before the gate sees the payment"; `packages/gate/test/hardening.test.ts`, "turns away refusals at three quarters full, and still takes accepted payments up to the cap".]
- Arbitrary input never crashes or accepts: [test: `packages/core/test/fuzz/payment.fuzz.test.ts`, "never throws on any value, and every outcome is accept-so-far or a defined refusal".]
- A rate-limited node is retried once and then left to the next node, instead of for about 15 seconds. [test: `packages/core/test/failover.test.ts`, "with a second node, a rate-limited node is retried once after the first backoff step and then left to the next".]

**Out of scope.** A distributed flood with many addresses and many fresh keys: it is limited only by the cap on concurrent chain reads (see section 5).

## 3. Invariants

Each is a statement the code is meant to keep, with the tests that enforce it. A test file path is relative to the repository root. "Mutation" refers to section 4.

1. **No accept without an Active key and an Active agent with the same owner at one finalized block.** `decideV2` accepts only when some accepted namespace holds an Active key record and an Active agent record of that key's owner, and it selects that pair; with no such pair it never accepts. The resolver refuses a block that is not finalized.
   - `packages/core/test/fuzz/decide.fuzz.test.ts`: "invariant 1: it accepts only with an Active key and an Active agent of the same owner, and it selects that pair"; "invariant 1, the other way: with no accountable pair anywhere it never accepts".
   - `packages/core/test/decide-v2.test.ts`: "owner_mismatch: an Active key whose Active agent has another owner"; "with one namespace it decides exactly as the v1 decision does".
   - `packages/core/test/gate-support.test.ts`: "refuses a block that is not finalized".
   - Mutation 1 (owner equality).

2. **Every read in a resolution is at the same block hash, even across failover.** A session pins the block it first reads or is given, and refuses a read that names another; when a failover node lacks the pinned block, the whole resolution pins again and reads everything again, never mixing.
   - `packages/core/test/fuzz/failover.fuzz.test.ts`: "never returns reads from two different blocks in one resolution, whatever fails in whatever order"; "uses the block of the first healthy node, when every node before it is dead or on another network".
   - `packages/core/test/failover.test.ts`: "the single-block rule: a session reads at one block" (four tests); "re-pins the whole resolution when the node it fails over to does not have the pinned block"; "keeps the single-block rule while failing over: every read of the resolution names the one pinned block".
   - Mutation 3 (single-block rule).

3. **Different owners across the accepted namespaces always refuse.** If two accepted namespaces hold key records, of any status, with different owners and at least one is Active, the verdict is `binding_conflict` whatever else holds, and the detail names each namespace, owner and status.
   - `packages/core/test/fuzz/decide.fuzz.test.ts`: "invariant 3: different owners across the accepted namespaces always refuse binding_conflict, whatever else holds"; "a conflict needs an Active record: if every key record is Revoked, different owners are not a conflict".
   - `packages/core/test/decide-v2.test.ts`: the "conflict" cases, including "wins over an otherwise accountable namespace, and over a pin".
   - `packages/core/test/receipt-v2.test.ts`: "is refused as binding_conflict, naming each namespace, owner and status, with the reads of both namespaces". [live: receipt `a9d262367e4848af74ca0d8257bbb3420c7109729de4410dbb4b89ccf2363875`.]
   - Mutation 2 (conflict check).

4. **The verdict does not depend on the order of the policy list.** The decision and the reason are the same for every order; only the namespace reported as matched may differ, and the accountable owner never does.
   - `packages/core/test/fuzz/decide.fuzz.test.ts`: "invariant 4: the verdict does not depend on the order of the policy list, only the reported namespace may"; "the order does not matter with an owner pin either".
   - `packages/core/test/decide-v2.test.ts`: "the policy list order does not change the verdict".

5. **`module_untrusted` refuses under "refuse", before any registry is read.** A registry that runs a module outside the trusted set refuses the payment, the receipt names the registry and the module, nothing is read from either registry, and the payer's response does not say which. Under "record" it accepts and flags the module.
   - `packages/core/test/modules.test.ts`: "refuses module_untrusted when %s runs a module outside the set, naming it"; "reads nothing from a registry whose module is not trusted: no parameter is encoded and no contract is invoked"; "a chain with no configured trusted set trusts nothing, so it fails closed"; "with \"record\" it accepts, and flags the untrusted module in the receipt".
   - `packages/gate/test/modules.test.ts`: "refuses module_untrusted before any registry read, and keeps a receipt that names the registry and the module". [live: pass 2 check b, receipts `82f38838...` and `e5126a8d...`.]
   - Mutation 4 (module trust check).

6. **A receipt id is the SHA-256 of the canonical body, and any change to the body changes it.** Key order never changes the id.
   - `packages/core/test/fuzz/validators.fuzz.test.ts`: "stay valid, and keep their id, when the keys of every object are put in another order"; "any single-field change is rejected by the validator, or it changes the id".
   - `packages/core/test/fuzz/canonical.fuzz.test.ts`: "is stable under key reordering"; "sorts property names by UTF-16 code units, as the RFC says, whatever the characters are".
   - `packages/core/test/fuzz/differential.test.ts`: "agree on 700 bodies and 500 decisions, from the fixed seed" (the id is computed independently in Python).
   - `packages/core/test/spec-vectors-v2.test.ts`: "canonical text, canonical bytes and id are reproduced".

7. **A v1 recorder signature never verifies as v2, and the reverse.** The message a recorder signs carries the version in its prefix.
   - `packages/core/test/receipt-v2.test.ts`: "a recorder signature made under the v1 prefix does not verify on a v2 receipt"; "a recorder signature made under the v2 prefix does not verify on a v1 receipt, and the v1 one still does".
   - `packages/core/test/spec-vectors-v2.test.ts`: "the recorder signature uses the v2 prefix and verifies against the address in the body".
   - `packages/core/test/fuzz/differential.test.ts`: "the Python recorder message for each version is the prefix and the id, and the prefixes differ".
   - Mutation 5 (version prefix).

8. **Validators and parsers never throw on any input.** The receipt validators return a list of problems for any value; the binding file parsers throw only `BindingFormatError`; the payment header decoder throws only `UsageError`; payment evaluation never throws.
   - `packages/core/test/fuzz/validators.fuzz.test.ts`: "on any value at all: they return a list of problems"; "on a valid vector edited anywhere: a leaf, a container, a deleted or added key, a cut array"; "on objects with hostile keys (**proto**, constructor, toString) and deep nesting".
   - `packages/binding/test/fuzz.test.ts`: "binding files: malformed input never throws anything but BindingFormatError" (four tests).
   - `packages/cli/test/fuzz.test.ts`: "on any text: returns a value or throws a UsageError, never anything else".
   - `packages/core/test/fuzz/payment.fuzz.test.ts`: "never throws on any value, and every outcome is accept-so-far or a defined refusal".

9. **The gate refuses before any facilitator call.** A refused payment is never sent to the facilitator, whether it is refused for a revoked key, a conflict or an untrusted module.
   - `apps/demo/test/seller.test.ts`: "refuses a payer whose key was revoked, with a receipt id in the header, before the facilitator is asked".
   - `packages/gate/test/gate.test.ts` (run in both namespace modes): the refusal cases check that `beforeVerify` aborts.
   - [live: pass 2 check b, the full seller with a trusted set that lacks the CIS-8004 module: the agent got `402 aa_not_accountable:module_untrusted`, and the facilitator log held only its startup `/supported` call, no verify and no settle.]

10. **A receipt holding a live authorization is not listed before settlement or expiry.** A receipt is listed only once it has a settlement, or its authorization expired more than a minute ago, or it holds no authorization; an unreadable expiry holds it back.
    - `packages/gate/test/parts.test.ts`: "holds back a receipt while its signed authorization could still be submitted on chain"; "releases a settled receipt at once, since its nonce is spent"; "releases a receipt that holds no authorization, and holds back one with an unreadable expiry".
    - `apps/demo/test/seller.test.ts`: "lists a receipt only once its authorization can no longer be submitted, and pages with a cursor".

11. **Plaintext endpoints are never used without the explicit flag.** A plaintext endpoint without `allowPlaintext: true` refuses construction before any connection is made; the environment needs `AA_ALLOW_PLAINTEXT`; no default endpoint list holds one; on an https page they are left out.
    - `packages/core/test/fuzz/failover.fuzz.test.ts`: "never connects to a plaintext endpoint that was not explicitly allowed, and refuses to be built with one" (a real listener counts connections); "a plaintext endpoint on an https page is left out, whether or not it was allowed".
    - `packages/core/test/failover.test.ts`: "a plaintext endpoint needs allowPlaintext to be true, and a tls one does not"; "the environment picks the endpoints: the network default is tls only, and plaintext needs AA_ALLOW_PLAINTEXT".

12. **The expected genesis comes from configuration, never from a node.** A reader is built with the configured network's genesis hash; it is required, with no default; a node that reports another genesis is refused, with no "first answer wins"; the correct node is still used, including when the liar answered first or the honest node was down at startup. The genesis also selects the trusted module set, so a node cannot choose that set.
    - `packages/core/test/failover.test.ts`, describe "the expected genesis comes from configuration, never from a node": "is required, and must be a genesis hash: there is no default and no first answer wins"; "refuses the first node to answer when it reports a wrong genesis, and uses the correct node that follows"; "does not lock the honest node out when it comes back after the liar answered first"; "with only a lying node, every read fails closed and nothing is accepted"; "a lone reader with a configured genesis asks nothing else of a node that reports another genesis"; "the environment gives the reader the configured network genesis". Also "an endpoint on another network is never believed, even when the honest one is down".

13. **A payment with one signed field changed never yields the original signer as accountable.** A changed `from`, `to`, `value`, `validAfter`, `validBefore`, `nonce` or signature digit recovers another signer or is refused.
    - `packages/core/test/fuzz/payment.fuzz.test.ts`: "evaluatePayment: any such change is refused, or recovers some other signer"; "evaluatePayment: a changed signature byte is refused, or recovers some other signer"; "any one signed field changed is refused, and the payer is never reported as the accountable original"; "a changed signature digit is refused too".

14. **Canonical JSON refuses what RFC 8785 cannot hold, and the TypeScript and Python implementations agree.** A lone surrogate, a non-finite number or a value that is not JSON has no canonical form, in a value or a property name; property names sort by UTF-16 code units.
    - `packages/core/test/fuzz/canonical.fuzz.test.ts`: "a lone surrogate is rejected the same way everywhere, in a value, in a property name and nested"; "refuses the values RFC 8785 cannot hold, always with an Error".
    - `packages/core/test/fuzz/differential.test.ts`: "agree on 700 bodies and 500 decisions, from the fixed seed".

15. **The binding bytes cover the account, the registry, the genesis, the namespace and the key.** Any change to one of them changes the bytes; an independent decoder reads every field back.
    - `packages/binding/test/fuzz.test.ts`: "round-trip: an independent decoder reads back every field of any valid request"; "a different %s always gives different bytes" (five fields); "the index and the subindex of the registry are not interchangeable".

16. **A cross-check disagreement refuses.** With the cross-check on and a second node up, a node that reports another hash, or the block not finalized, or does not know the block, refuses `chain_read_failed` with a detail that names both nodes; an accepted receipt never records a node that disagreed.
    - `packages/core/test/failover.test.ts`: "refuses chain_read_failed, naming both nodes, when the second reports another hash"; "refuses when the second node knows the block but not as finalized"; "refuses when the second node does not have the block after two more tries".
    - `packages/core/test/fuzz/failover.fuzz.test.ts`: "with the cross-check on, an accepted receipt never records a node that disagreed".
    - `packages/gate/test/modules.test.ts`: "refuses without naming the nodes to the payer, and the receipt names both".

17. **A module outside the replayer's trusted set is a warning, not a failure.** Replay still checks every read byte for byte.
    - `packages/core/test/modules.test.ts`: "a module outside the replayer set is a warning, not a failure, and the reads still pass byte for byte".

18. **A rate limit moves a resolution to the next node within about one backoff step.** With a second node, a rate-limited node is retried once after 500 ms and then left; a lone node keeps the full backoff.
    - `packages/core/test/failover.test.ts`: "with a second node, a rate-limited node is retried once after the first backoff step and then left to the next" (measured 619 ms against a real local rate-limiting server); "a lone node keeps the full backoff: five retries, 500, 1000, 2000, 4000 and 8000 ms (virtual time here)".

## 4. How the invariants were checked

**Property tests** (fast-check 4.10.0, fixed seed 20261203, printed by each file; `AA_FUZZ_SEED` changes it and `AA_FUZZ_LONG=1` runs twenty times as many cases). They are in `packages/core/test/fuzz/`, `packages/binding/test/fuzz.test.ts` and `packages/cli/test/fuzz.test.ts`.

**Differential test.** `packages/core/test/fuzz/differential.test.ts` builds 1,200 items from the seed (700 receipt bodies, 500 decision inputs) and runs `spec/differential_check.py` as a subprocess, which shares no code with the TypeScript. They must agree on the canonical bytes, the id, both recorder message strings, whether a body has a canonical form, and the `decideV2` reason and matched namespace. It found one disagreement on its first run (section 6); it now agrees.

**Mutation check.** For five guards, the enforcing guard was removed with the file tool, the tests that should catch it were run, and the exact original was restored. The SHA-256 of each file was recorded before and after (`~/aa-evidence/stage1p3/mutation-hashes-*.txt`).

| Guard                               | File                                         | Caught by                                                                                                                                                                         | Restored hash matches |
| ----------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Owner equality of key and agent     | `packages/core/src/decide-v2.ts`             | `decide.fuzz.test.ts` (invariant 1, both directions; the existing-reason test), `decide-v2.test.ts` (owner_mismatch, the one-namespace equivalence cases), `differential.test.ts` | yes                   |
| Conflict check                      | `packages/core/src/decide-v2.ts`             | `decide.fuzz.test.ts` (invariants 3 and 4, the pin case), `decide-v2.test.ts` (five conflict cases), `receipt-v2.test.ts`, `differential.test.ts`                                 | yes                   |
| Single-block rule                   | `packages/core/src/chain/failover-reader.ts` | `failover.test.ts` ("refuses every read that names a block other than the one it pinned"; "a block the caller hands in ...")                                                      | yes                   |
| Module trust check                  | `packages/core/src/resolver-v2.ts`           | `modules.test.ts` (eight tests), `packages/gate/test/modules.test.ts`, `packages/cli/test/cli.test.ts` ("--trusted-modules replaces the built-in set ...")                        | yes                   |
| Version prefix in recorder messages | `packages/core/src/receipt.ts`               | `receipt-v2.test.ts` (the v1 prefix test), `spec-vectors-v2.test.ts`, `differential.test.ts`                                                                                      | yes                   |

## 5. Honest limits

Carried from the README, and still true:

- Only payments signed by an ordinary EVM key (EIP-3009 `transferWithAuthorization`) can be resolved. Permit2 and smart contract wallet signatures (ERC-1271, ERC-6492) are refused as unsupported.
- A stolen key is accepted as the agent until its owner revokes the agent. Revocation shows on the next read of a finalized block.
- The default registry addresses are the testnet deployment. Mainnet registries are read for module review only.
- A binding proof is permanent consent for the account it names. Its label and creation time are not signed, and a checker must never decide anything from them.
- The registry is keyed by public key, so `allegedly bind status` cannot answer for an address alone (inferred from the CIS-8 key types and a failed probe).
- `allegedly bind sign` does not check the permissions of the key file.
- The public testnet node rate-limits bursts. The reader spaces its calls, backs off on a rate limit, and refuses when it cannot read the chain.
- A replay shows that a receipt is consistent with the registries it names, not that those registries are the right ones.
- The gate's abuse control raises the cost of flooding it and does not remove it. A flood from many addresses with many fresh keys is limited only by the cap on concurrent chain reads. The receipt store never rotates.
- Settling needs the facilitator's account to hold gas.
- The settle recheck narrows the window in which a payer can be revoked between verify and settle. It cannot close it, because the facilitator submits the transfer after the recheck.

Added by this threat model:

- **Operators can transfer an agent.** An operator cannot change an agent's metadata, reference or URI, or revoke it, but it can transfer the token. The new owner then holds whatever metadata the old owner wrote, and the reference is cleared. The gate fails closed after a transfer, and an owner-written mandate must name its owner. [stage0: P2.]
- **A thief can force `binding_conflict` refusals.** Whoever holds an agent's key can bind it to their own account in another namespace, and every payment from that key is then refused until the owner sorts it out. The gate prefers refusing to guessing which owner is right.
- **A plaintext failover node is the sole source of truth while the primary is down.** A path attacker on it can make any key look accountable. Turn failover to a plaintext node on only if that is acceptable, and replay receipts on a TLS node afterwards. The cross-check helps only when two nodes are up.
- **The trusted module set and the configured genesis are local and unsigned.** An attacker who can change `AA_TRUSTED_MODULES_FILE` or the configuration controls what is trusted.
- **Verify-side gaps for presentations (Stage 0, to confirm; these are findings from one SDK version, not claims that Concordium has a bug).** In SDK 12.1.0 with `@concordium/rust-bindings` 4.1.0, observed: `verify` accepted a presentation whose context block hash was a real block 200,000 blocks old and one whose block hash was a random 32-byte value, so the context block gives no freshness unless the verifier checks it; the weak-linking proof (which would show control of the account's keys) came out empty from the headless path and `verify` accepted an empty one and 128 hex characters of junk; the credential status is returned beside the result, so `verify` can succeed while the status is `Expired`; a statement such as "ID not expired" states a constant bound, not the verification date. Not tested: whether the Concordium wallet produces a non-empty weak-linking proof, and whether another verifier (the hosted `web3id-verifier`, the Rust SDK directly) checks it. [stage0: "P4. Presentation binding" and "P4 completion".] Nothing in this repository relies on presentations yet.
- **The tests cover what they cover.** The property and differential tests are offline. The Python implementation is independent for canonical bytes, ids, recorder messages and the decision rule, not for chain reads or for decoding contract return values. The failover tests use real sockets for dead and hung nodes and recorded readers for healthy nodes, because no stub that speaks the node protocol exists in the repository; a node that answers in a way no recording has is not generated.
- **Node answers are not signed.** A receipt records what a node said. Nothing in Concordium lets a verifier check that a read result came from consensus without running a node.

## 6. Bugs the pass found

1. `spec/verify_vectors.py` (the independent Python verifier) sorted property names by code point, not by UTF-16 code unit as RFC 8785 requires, so it disagreed with the TypeScript on a body that has a name with a character above U+FFFF next to a name at U+E000 to U+FFFF. Found by the differential test; minimal case: `{"...": "...", "\u{d3ccb}": null}`. Fixed in Python, and the docstring that excused it was removed.
2. The new single-block guard threw synchronously from methods that return promises, so a caller using `.catch` would miss it. Found by its own test; fixed.
3. `FailoverChainReader` took its expected genesis from the first node that answered and then locked out any other (pass 2). Fixed in this pass (invariant 12).
