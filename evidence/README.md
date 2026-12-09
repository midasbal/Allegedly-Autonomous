# Evidence

What the system did on the live Concordium testnet and on Base Sepolia, as files. Each claim of the README and of `spec/threat-model.md` that rests on a live run points here. Every file under this folder is listed in [manifest.json](manifest.json) with its size and SHA-256, and a test (`packages/core/test/evidence.test.ts`) checks that they match.

## How to read it

- **Receipts, receipt stores (`receipts.jsonl`), logs and bundles are the real files of the runs, byte for byte.** A receipt can be checked without trusting this folder: `allegedly replay <receipt.json>` recomputes its id and signature and replays its chain reads against a node; `allegedly bundle verify` and `allegedly log verify` do the same for bundles and logs.
- **Command outputs and logs are text the tools printed.** They were not edited. A few were left out because they held absolute paths of the machine they ran on, or the names of private files; the rest of this README says which kinds.
- Everything ran on **testnet** (Concordium testnet, Base Sepolia). The testnet identity provider checks nothing, so the owners in these files are self-asserted, and the attribute values behind the presentations are made up. The accounts, keys and agents are throwaway or demo ones.

## What is not published here, and why

- The raw reports of the test runner and of the mutation checks: they hold the absolute paths of the machine. Their counts and the names of the failing tests are in `test-runs/summary.md` and `mutations/index.md`.
- The per-agent answers of the comparison with the hosted tools, and the full scans of the agent registries: they list agents that belong to other people. Counts are in `mainnet-and-conformance/comparison-summary.md` and in the scan logs.
- Output of the secrets sweep, key files, seed phrases, identity objects, and any file that named a private path.
- No hashed artifact (a receipt, a bundle, a log, a presentation) was edited to remove anything: where one could not be published as it is, it is not here.

<a id="explorer-links"></a>

## Explorer links

Base Sepolia transactions link to BaseScan (`https://sepolia.basescan.org/tx/<hash>`). Concordium testnet transactions link to CCDExplorer (`https://ccdexplorer.io/testnet/transaction/<hash>`; the form for the mainnet is `https://ccdexplorer.io/mainnet/transaction/<hash>`, and no mainnet transaction is recorded here). The hash in the same row finds the transaction in any Concordium explorer or through a node (`GetBlockItemStatus`).

## Claims and the files that support them

### Binding a key

| Claim | Files |
|---|---|
| A key is bound under the CAIP-2 namespace of the payment chain, the agent is pointed at it, and the old binding under the bare namespace is revoked: each a Concordium transaction, each followed by a receipt of what the gate then says | [`step1-request.json`](key-binding/caip2-binding/step1-request.json), [`step1-proof.json`](key-binding/caip2-binding/step1-proof.json), [`step1-tx.json`](key-binding/caip2-binding/step1-tx.json), [`step1-after-bind-caip2.json`](key-binding/caip2-binding/step1-after-bind-caip2.json), [`step2-tx.json`](key-binding/caip2-binding/step2-tx.json), [`step2-after-set-reference.json`](key-binding/caip2-binding/step2-after-set-reference.json), [`step3-tx.json`](key-binding/caip2-binding/step3-tx.json), [`step3-after-revoke-bare-key.json`](key-binding/caip2-binding/step3-after-revoke-bare-key.json), [`baseline-before-migration.json`](key-binding/caip2-binding/baseline-before-migration.json) |
| A binding that conflicts across namespaces is refused (`binding_conflict`) | [`a-conflict-refusal.json`](key-binding/caip2-binding/a-conflict-refusal.json) |
| A paid request is checked, settled and its receipt verifies; a version 1 receipt still replays | [`c-verify-receipt.json`](key-binding/caip2-binding/c-verify-receipt.json), [`c-settle-receipt.json`](key-binding/caip2-binding/c-settle-receipt.json), [`c-verify-receipt-id.txt`](key-binding/caip2-binding/c-verify-receipt-id.txt), [`d-v1-stored-receipt.json`](key-binding/caip2-binding/d-v1-stored-receipt.json), data/ (the seller's receipt store and pin book), the two logs |
| The README walkthrough of `allegedly bind` (request, sign, verify, status) | `key-binding/readme-walkthrough/` |

### Module trust, failover and the cross-check

| Claim | Files |
|---|---|
| A registry on a module outside the trusted set is refused, or recorded and flagged, as the policy says | [`b1-module-untrusted-refuse.json`](module-trust-and-failover/b1-module-untrusted-refuse.json), [`b2-module-untrusted-record.json`](module-trust-and-failover/b2-module-untrusted-record.json), [`b3-seller-module-untrusted.json`](module-trust-and-failover/b3-seller-module-untrusted.json), [`replay-b1-module-untrusted-refuse.txt`](module-trust-and-failover/replay-b1-module-untrusted-refuse.txt) |
| The default path is accountable and repeatable (three direct reruns give the same receipt) | [`a-default-accountable.json`](module-trust-and-failover/a-default-accountable.json), `module-trust-and-failover/rerun/a-direct-rerun-*.json`, [`replay-a-default-accountable.txt`](module-trust-and-failover/replay-a-default-accountable.txt) |
| With the first node unreachable (a closed port) the reader fails over, and the receipt says so | [`c-failover-closed-port.json`](module-trust-and-failover/c-failover-closed-port.json), `module-trust-and-failover/rerun/c-failover-rerun-*.json`, [`replay-c-failover-closed-port.txt`](module-trust-and-failover/replay-c-failover-closed-port.txt) |
| With two live nodes, the cross-check agrees on the pinned block | [`d-crosscheck-two-live.json`](module-trust-and-failover/d-crosscheck-two-live.json), [`replay-d-crosscheck-two-live.txt`](module-trust-and-failover/replay-d-crosscheck-two-live.txt) |
| The module references of the registries of both networks, and which are trusted | [`e-modules-testnet.txt`](module-trust-and-failover/e-modules-testnet.txt), [`e-modules-mainnet.txt`](module-trust-and-failover/e-modules-mainnet.txt), [`e-modules-mainnet.json`](module-trust-and-failover/e-modules-mainnet.json), [`e-modules-mainnet-untrusted.txt`](module-trust-and-failover/e-modules-mainnet-untrusted.txt) |
| What a browser would be told by a node endpoint (CORS preflight), and how long a revoke takes to turn into a refusal | [`cors-probe.txt`](module-trust-and-failover/cors-probe.txt), [`latency.txt`](module-trust-and-failover/latency.txt) |

### The owner mandate

| Claim | Files |
|---|---|
| A payment within the mandate is accepted; one above the maximum, to a payee outside the list, after expiry, or with a required mandate absent is refused; clearing the mandate restores the default | [`c2-within-mandate-run.json`](mandates/c2-within-mandate-run.json), [`c3-above-max.out`](mandates/c3-above-max.out), [`c4-payee-outside.out`](mandates/c4-payee-outside.out), [`c5-expired-run.json`](mandates/c5-expired-run.json), [`c6-default-run.json`](mandates/c6-default-run.json), [`c7-require-absent.out`](mandates/c7-require-absent.out), `mandates/receipts/`, [`mandate-after-clear.json`](mandates/mandate-after-clear.json) |
| The mandate is written and cleared on chain by the owner | [`tx1-mandate-set.json`](mandates/tx1-mandate-set.json), [`tx2-clear-dryrun.json`](mandates/tx2-clear-dryrun.json), [`tx2-mandate-clear.json`](mandates/tx2-mandate-clear.json) |
| Which characters and how many bytes the registry accepts for a mandate | [`grammar-dry-run.txt`](mandates/grammar-dry-run.txt) |

### Key rotation with continuity

| Claim | Files |
|---|---|
| The demo agent moves to a new key in three transactions; the new key is accepted as a continuation of the old one, and the old key is refused as revoked | [`rotate-output.json`](key-rotation/rotate-output.json), [`r4-new-key-run.json`](key-rotation/r4-new-key-run.json), [`r5-old-key-run.json`](key-rotation/r5-old-key-run.json), `key-rotation/receipts/` |

### Displacement and the pin check

| Claim | Files |
|---|---|
| A second account can bind a key that another account's agent stands behind, under the same namespace, and what the gate then says (before and after, with the bare-namespace-only and the default policy) | [`dry-run.txt`](displacement/dry-run.txt), `displacement/takeover/`, `displacement/takeover-register/` |
| Revoking the original agent, and registering again after the revoke, change what the gate says | `displacement/revoke-original/`, `displacement/revoke-original/register-after-revoke/`, `displacement/revoke-original/A-revoke-output.txt`, `displacement/revoke-original/A-register-output.txt` |
| A seller that pinned the key to its original owner refuses after the takeover | `displacement/pin-check/` |

### The agent card

| Claim | Files |
|---|---|
| The demo card is set on chain (URI and hash), our card check passes, and the hosted tools' checks of the same card | [`card-set-dryrun.json`](agent-card/card-set-dryrun.json), [`card-set-tx.json`](agent-card/card-set-tx.json), [`our-card-check.json`](agent-card/our-card-check.json), [`hosted-check-badge.json`](agent-card/hosted-check-badge.json), [`hosted-verify-agent-card.json`](agent-card/hosted-verify-agent-card.json) |
| A request is paid and checked after the card was set | [`paid-run.json`](agent-card/paid-run.json), [`paid-receipt.json`](agent-card/paid-receipt.json), [`paid-receipt-verify-phase.json`](agent-card/paid-receipt-verify-phase.json), [`receipts-index.json`](agent-card/receipts-index.json) |

### The accountability extension and the preflight

| Claim | Files |
|---|---|
| The 402 challenge carries the payee's accountability advertisement, in its header and decoded | [`challenge-b64.txt`](payee-and-preflight/challenge-b64.txt), [`challenge-decoded.json`](payee-and-preflight/challenge-decoded.json), [`challenge-headers.txt`](payee-and-preflight/challenge-headers.txt), [`challenge-body.txt`](payee-and-preflight/challenge-body.txt), [`header-size.json`](payee-and-preflight/header-size.json) |
| The agent's preflight refuses before signing when the advertisement does not hold, and pays when it does | [`preflight-refusal.json`](payee-and-preflight/preflight-refusal.json), [`paid-run.json`](payee-and-preflight/paid-run.json), [`paid-receipt.json`](payee-and-preflight/paid-receipt.json) |

### Owner attribute attestation

| Claim | Files |
|---|---|
| A payment with a valid presentation (an "over 18" range statement and a "document not expired" range statement, nothing revealed) is accepted, and replays | [`presentation.json`](attestation/presentation.json), [`accept-run.json`](attestation/accept-run.json), [`accept-receipt.json`](attestation/accept-receipt.json), [`accept-replay.txt`](attestation/accept-replay.txt), [`replay-all.txt`](attestation/replay-all.txt) |
| No presentation, a presentation with one byte changed, a country excluded, a maximum age of 60 seconds, and the old demo agent are each refused or flagged as the policy says | [`refuse-1-no-attestation.json`](attestation/refuse-1-no-attestation.json), [`refuse-2-one-byte-changed.json`](attestation/refuse-2-one-byte-changed.json), [`refuse-5-old-demo-agent.json`](attestation/refuse-5-old-demo-agent.json), [`presentation-tampered.json`](attestation/presentation-tampered.json), `attestation/verdicts/`, [`record-failing-run.json`](attestation/record-failing-run.json), `attestation/receipts-record/`, `attestation/receipts-require/` |
| The presentation's hash is anchored in the agent's metadata by the owner, and the check against the chain passes | [`anchor-set.json`](attestation/anchor-set.json), [`attest-check-chain.txt`](attestation/attest-check-chain.txt), [`register.json`](attestation/register.json), [`bind.json`](attestation/bind.json), [`status.json`](attestation/status.json), [`index.json`](attestation/index.json) |

### The native Concordium rail, the payee check and the owner sponsor

| Claim | Files |
|---|---|
| Native payments in CCD and in the EUDemo token are accepted (the sender signs, the sponsor pays the fee), with the receipts and their replays | [`native-payment-ccd.json`](native-rail/native-payments/native-payment-ccd.json), [`native-payment-eudemo.json`](native-rail/native-payments/native-payment-eudemo.json), [`receipt-ccd-accept.json`](native-rail/native-payments/receipt-ccd-accept.json), [`receipt-eudemo-accept.json`](native-rail/native-payments/receipt-eudemo-accept.json), [`replay-ccd-accept.txt`](native-rail/native-payments/replay-ccd-accept.txt), [`replay-eudemo-accept.txt`](native-rail/native-payments/replay-eudemo-accept.txt), `native-rail/native-payments/fee-info*.json`, `native-rail/native-payments/balances-*.jsonl`, `native-rail/native-payments/faucet-*.txt` |
| The refusals: tampered amount, tampered nonce, no token claim, a payer that is not the agent's wallet, the owner paying where the agent's own wallet is registered | `native-rail/native-payments/receipt-refuse-*.json`, [`refusals.jsonl`](native-rail/native-payments/refusals.jsonl), [`refusal-eudemo-from-owner.json`](native-rail/native-payments/refusal-eudemo-from-owner.json) |
| An agent with a wallet of its own: set on chain, and the payment from the owner refused | [`set-agent-wallet.txt`](native-rail/native-payments/set-agent-wallet.txt), [`receipt-refuse-eudemo-from-owner.json`](native-rail/native-payments/receipt-refuse-eudemo-from-owner.json) |
| A payee that the agent checks first, on both rails, and the refusal of a forged advertisement | [`receipt-evm-payee.json`](native-rail/payee-and-onboarding/receipt-evm-payee.json), [`receipt-native-payee.json`](native-rail/payee-and-onboarding/receipt-native-payee.json), `native-rail/payee-and-onboarding/replay-*-payee.txt`, [`refusal-forged-advert.json`](native-rail/payee-and-onboarding/refusal-forged-advert.json), [`forged-advert-seller.txt`](native-rail/payee-and-onboarding/forged-advert-seller.txt) |
| An owner with no CCD is onboarded: the sponsor pays for the bind and the registration, within an allow-list; transactions it must not co-sign are refused | `native-rail/payee-and-onboarding/tx1-bind*.json`, `native-rail/payee-and-onboarding/tx2-register*.json`, [`tx5-bind-sponsored.json`](native-rail/payee-and-onboarding/tx5-bind-sponsored.json), [`tx6-register-sponsored.json`](native-rail/payee-and-onboarding/tx6-register-sponsored.json), [`onboarded-owner-agent.json`](native-rail/payee-and-onboarding/onboarded-owner-agent.json), [`owner-sponsor-refusals.jsonl`](native-rail/payee-and-onboarding/owner-sponsor-refusals.jsonl), [`replay-onboarded-owner-agent.txt`](native-rail/payee-and-onboarding/replay-onboarded-owner-agent.txt) |

### The receipt log, its anchors and dispute bundles

| Claim | Files |
|---|---|
| The seller's receipt log is anchored on Concordium twice, and the anchors verify offline and online | [`anchor-1.json`](receipt-log-and-bundles/anchor-1.json), [`anchor-2.json`](receipt-log-and-bundles/anchor-2.json), [`log-verify-online.txt`](receipt-log-and-bundles/log-verify-online.txt), `receipt-log-and-bundles/data/receipts/` |
| A dispute bundle verifies offline and online, and a tampered bundle does not | [`bundle-9806.json`](receipt-log-and-bundles/bundle-9806.json), [`bundle-9806-tampered.json`](receipt-log-and-bundles/bundle-9806-tampered.json), [`bundle-verify-offline.txt`](receipt-log-and-bundles/bundle-verify-offline.txt), [`bundle-verify-online.txt`](receipt-log-and-bundles/bundle-verify-online.txt), [`bundle-verify-tampered.txt`](receipt-log-and-bundles/bundle-verify-tampered.txt), [`bundle-tamper.txt`](receipt-log-and-bundles/bundle-tamper.txt) |
| An audit finds a receipt that was left out of a copy of a seller's store, with and without the agent's own log | [`audit-original.txt`](receipt-log-and-bundles/audit-original.txt), [`audit-copy-omitted-receipt-2.txt`](receipt-log-and-bundles/audit-copy-omitted-receipt-2.txt), `receipt-log-and-bundles/log-verify-copy-omitted-receipt-*.txt`, `receipt-log-and-bundles/data-omitted-receipt-*/`, [`agent-9806-log.jsonl`](receipt-log-and-bundles/agent-9806-log.jsonl) |

### The ERC-8004 link

| Claim | Files |
|---|---|
| The demo agent is registered on Base Sepolia as ERC-8004 agent 11050, its wallet is set to the demo key, and its tokenURI is the demo card | [`base-sepolia-txs.jsonl`](erc8004-link/base-sepolia-txs.jsonl), [`card-set-tx.json`](erc8004-link/card-set-tx.json) |
| `allegedly link check` reports the two-way link (before and after the fixes made on review) | [`link-check-6b06.txt`](erc8004-link/link-check-6b06.txt), [`link-check-6b06-fix.txt`](erc8004-link/link-check-6b06-fix.txt) |

### Mainnet reads and the comparison with the hosted tools

| Claim | Files |
|---|---|
| Our own resolver agrees with the hosted tools on every key both can answer, on both networks (counts only) | [`comparison-summary.md`](mainnet-and-conformance/comparison-summary.md) |
| The scans of the agent registries at one pinned block, and the requests made to the hosted services (141, at most one a second) | `mainnet-and-conformance/scan-*.log`, `mainnet-and-conformance/scan-*.jsonl.block`, [`hosted-requests.jsonl`](mainnet-and-conformance/hosted-requests.jsonl) |

### The first investigation

| Claim | Files |
|---|---|
| The findings of the investigation that preceded the code, with its transactions | [`findings.md`](foundations/findings.md), [`transactions.md`](foundations/transactions.md) |

### Mutation checks

| Claim | Files |
|---|---|
| Each guard of the threat model was removed or weakened in turn and the tests that guard it failed; the source was then restored | mutations/index.md and the records beside it |

### Test runs

| Claim | Files |
|---|---|
| The counts of the full-suite and fuzz runs over the work | [`summary.md`](test-runs/summary.md) |

### The independent verifiers

| Claim | Files |
|---|---|
| The Python verifiers (receipt v1 and v2, binding proofs v1 and v2) agree with the TypeScript on every vector | `verifiers/` |

### The live run of 9 December 2026

| Claim | Files |
|---|---|
| A complete manual run on the live site with real wallets (bind, register, pay, replay, revoke, pay again) produced an accountable receipt, with its settlement on Base Sepolia, and a refusal receipt after the revocation. Both are the files the service sent, unchanged; their ids and signatures verify offline, and both replay live against Concordium testnet (the payment receipt with its settlement). They are the verifier's samples S5 and S6 | [README.md](live-run-2026-12-09/README.md), [`live-payment-receipt.json`](live-run-2026-12-09/live-payment-receipt.json), [`live-refusal-receipt.json`](live-run-2026-12-09/live-refusal-receipt.json), [`live-offline-verify.txt`](live-run-2026-12-09/live-offline-verify.txt), [`live-payment-replay-online.txt`](live-run-2026-12-09/live-payment-replay-online.txt), [`live-refusal-replay-online.txt`](live-run-2026-12-09/live-refusal-replay-online.txt), [`live-refusal-replay-online-first-attempt-node-timeout.txt`](live-run-2026-12-09/live-refusal-replay-online-first-attempt-node-timeout.txt) |

### Receipts recorded before the version 2 freeze

Receipt version 2 was frozen on 2026-12-04 (see [spec/receipt-v2-history.md](../spec/receipt-v2-history.md)). Some of the receipts in this folder were recorded while it was still being built, and the receipt schema they were recorded under is not the frozen one. They are real files of real runs and they are **not edited**: a receipt is signed and its id is the hash of its body, so changing a field would make them something else. Each still has the id its body hashes to and a valid recorder signature (a test checks it), but a replay of one of them under the frozen schema stops at its first check, `receipt.structure`, before any chain read. This is a statement about the format of the file, not a finding about the chain or the verdict.

A test (`packages/core/test/evidence.test.ts`, "every receipt validates against the current schema") checks every receipt of this folder against the frozen schema, and names the ones that are known not to pass, with the reason for each. It fails if any other receipt does not pass, and it fails if a file on its list starts to pass (so the list cannot go stale). In all, 18 of the 143 receipts of this folder do not pass, in three groups.

| Files | What differs from the frozen schema | Why |
|---|---|---|
| `native-rail/native-payments/receipt-ccd-accept.json`, `native-rail/native-payments/receipt-refuse-not-the-wallet.json` and lines 2, 5, 6 and 7 of `native-rail/native-payments/data/receipts/receipts.jsonl` | The native rail's decoded match: `decoded.selected` has `keyOwner` where the frozen schema has `owner` (a native payment binds no key, so the owner is the agent's), the match lacks `via: "agent-wallet"`, and the key fields of the match are set where the frozen schema has them `null` | Recorded on 2026-12-03 (the date of the native rail's transactions in the table below), the day before the freeze, when the shape of a native receipt was still changing; the frozen schema came after and the files were not re-recorded, because that would make them different files. The current native example is [`receipt-eudemo-accept.json`](native-rail/native-payments/receipt-eudemo-accept.json), which has the frozen form. The history in `spec/receipt-v2-history.md` names the native rail as a feature but does not list this change of shape |
| The 9 receipts of `attestation/` listed in the test whose body records an attestation (`accept-receipt.json`, two in `receipts-record/`, two in `receipts-require/`, and four in `verdicts/`) | `body.policy.attestationRequirement.maxAgeSeconds` is a number (3600) where the frozen schema has a decimal string, and `body.decoded.attestation.contextBlock.ageSeconds` is a number where the frozen schema has a decimal string | Recorded on 2026-12-03 (the date of the attestation transactions in the table below), the day before the freeze. The frozen schema writes these two integers as decimal strings; these files, recorded earlier, have them as numbers. They were not re-recorded, because that would make them different files |
| The 3 other receipts of `attestation/receipts-require/` | Only `body.policy.attestationRequirement.maxAgeSeconds`, as above | The same |

No other receipt of the folder fails. The live run of 9 December is in the frozen form.

## Transactions

31 Concordium testnet transactions and 16 Base Sepolia transactions are recorded in the files above; the 16 of the first investigation are in [foundations/transactions.md](foundations/transactions.md). The live run of 9 December 2026 adds 3 Concordium testnet transactions and 1 Base Sepolia transaction, at the end of the table (34 and 17 in all). Dates are those of the records.

| Date | Network | What | Transaction | Recorded in |
|---|---|---|---|---|
| 2026-12-02 | Base Sepolia | Settlement of a payment after the mandate was cleared | [`0xd86338713a503fd510e2f8ac21d979cb2af35e0886eba1d9b570fd6d6eee213d`](https://sepolia.basescan.org/tx/0xd86338713a503fd510e2f8ac21d979cb2af35e0886eba1d9b570fd6d6eee213d) | [c6-default-run.json](mandates/c6-default-run.json) |
| 2026-12-02 | Base Sepolia | Settlement of a payment from the new key after rotation | [`0x480fc1283a6645b375060548c9ba3f44cae4e76a851c759abc25596925ff08b5`](https://sepolia.basescan.org/tx/0x480fc1283a6645b375060548c9ba3f44cae4e76a851c759abc25596925ff08b5) | [r4-new-key-run.json](key-rotation/r4-new-key-run.json) |
| 2026-12-02 | Base Sepolia | Settlement of a payment to a seller whose card the agent had checked | [`0xfeea04e812f3b3298f82caa8d5cd6e80629df947b8dec9a4182daaa6fd778e65`](https://sepolia.basescan.org/tx/0xfeea04e812f3b3298f82caa8d5cd6e80629df947b8dec9a4182daaa6fd778e65) | [facilitator.log](agent-card/facilitator.log) |
| 2026-12-02 | Base Sepolia | Settlement of a payment within the mandate | [`0xa2d62760cf451349828f3496d309db7b30a4db7609f563b864bf77e95e23d43d`](https://sepolia.basescan.org/tx/0xa2d62760cf451349828f3496d309db7b30a4db7609f563b864bf77e95e23d43d) | [c2-within-mandate-run.json](mandates/c2-within-mandate-run.json) |
| 2026-12-02 | Base Sepolia | Settlement of the first paid request | [`0x1998c028bbb7cb7acbba0a270423c99b902184e7dcc5428467c252f88dd0cb8d`](https://sepolia.basescan.org/tx/0x1998c028bbb7cb7acbba0a270423c99b902184e7dcc5428467c252f88dd0cb8d) | [c-settle-receipt.json](key-binding/caip2-binding/c-settle-receipt.json) |
| 2026-12-02 | Base Sepolia | Test USDC moved to the demo agent's new key (funding) | [`0x31a119481bc58eb060f88c97d65b3e95da43be1fe43fd84a309c3cdd3340d262`](https://sepolia.basescan.org/tx/0x31a119481bc58eb060f88c97d65b3e95da43be1fe43fd84a309c3cdd3340d262) | [usdc-transfer-sent.txt](mandates/usdc-transfer-sent.txt) |
| 2026-12-02 | Concordium testnet | Bind the demo agent's EVM key under `eip155:84532` | [`cf4b370a786110c81aff02c7d2b5c19f5eaf06d69b412782d91d49e716449caa`](https://ccdexplorer.io/testnet/transaction/cf4b370a786110c81aff02c7d2b5c19f5eaf06d69b412782d91d49e716449caa) | [step1-tx.json](key-binding/caip2-binding/step1-tx.json) |
| 2026-12-02 | Concordium testnet | Clear the mandate (an empty value) | [`cf4e5ccee18f6d8528234ec8db85f33129eda0907a81f19544cef693fe684f16`](https://ccdexplorer.io/testnet/transaction/cf4e5ccee18f6d8528234ec8db85f33129eda0907a81f19544cef693fe684f16) | [tx2-mandate-clear.json](mandates/tx2-mandate-clear.json) |
| 2026-12-02 | Concordium testnet | Key rotation, step 1: submit the new key's binding proof | [`11360414d7a4f79b72d472941b07b5e151e7d7a09c36b5ab05d688b5ac86bc98`](https://ccdexplorer.io/testnet/transaction/11360414d7a4f79b72d472941b07b5e151e7d7a09c36b5ab05d688b5ac86bc98) | [rotate-output.json](key-rotation/rotate-output.json) |
| 2026-12-02 | Concordium testnet | Key rotation, step 2: point the agent at the new key | [`6401fd765d5e39ebc8d7a4ff7f97f12c5df8c92295d10290b85c55535afcfd96`](https://ccdexplorer.io/testnet/transaction/6401fd765d5e39ebc8d7a4ff7f97f12c5df8c92295d10290b85c55535afcfd96) | [rotate-output.json](key-rotation/rotate-output.json) |
| 2026-12-02 | Concordium testnet | Key rotation, step 3: revoke the old key's binding | [`0e668d928e82e845fee46a5b48a5920a8f75e7f3fd51621c971466c3f7456212`](https://ccdexplorer.io/testnet/transaction/0e668d928e82e845fee46a5b48a5920a8f75e7f3fd51621c971466c3f7456212) | [rotate-output.json](key-rotation/rotate-output.json) |
| 2026-12-02 | Concordium testnet | Point the demo agent's external reference at that key | [`3778346bab542aa6162a1a70f0508fb46c10151c7806e89fec9e2bd1d8c2d643`](https://ccdexplorer.io/testnet/transaction/3778346bab542aa6162a1a70f0508fb46c10151c7806e89fec9e2bd1d8c2d643) | [step2-tx.json](key-binding/caip2-binding/step2-tx.json) |
| 2026-12-02 | Concordium testnet | Revoke the key's old binding under the bare `eip155` namespace | [`9540ac551a204b30a629bee4707f167eab6453b1060e220081a42aa57d74fb99`](https://ccdexplorer.io/testnet/transaction/9540ac551a204b30a629bee4707f167eab6453b1060e220081a42aa57d74fb99) | [step3-tx.json](key-binding/caip2-binding/step3-tx.json) |
| 2026-12-02 | Concordium testnet | Set the demo agent's card URI and hash | [`f6406258845cfa049972eb83af821d54850ead4460b8b1df0431438e87f90c20`](https://ccdexplorer.io/testnet/transaction/f6406258845cfa049972eb83af821d54850ead4460b8b1df0431438e87f90c20) | [card-set-tx.json](agent-card/card-set-tx.json) |
| 2026-12-02 | Concordium testnet | Takeover experiment: a second account binds the key under the bare namespace | [`7896bef494b982082f584bf665af19e353fb61398492776071122d8666d348eb`](https://ccdexplorer.io/testnet/transaction/7896bef494b982082f584bf665af19e353fb61398492776071122d8666d348eb) | [A-displacement.json](displacement/takeover/A-displacement.json) |
| 2026-12-02 | Concordium testnet | Write the demo agent's mandate (`aa/mandate`) | [`1ef3cf436452543cc179c9e89e47d4fb2e720b1e7289cf236f413d3d811a781f`](https://ccdexplorer.io/testnet/transaction/1ef3cf436452543cc179c9e89e47d4fb2e720b1e7289cf236f413d3d811a781f) | [tx1-mandate-set.json](mandates/tx1-mandate-set.json) |
| 2026-12-03 | Base Sepolia | Settlement of a payment after the accountability preflight | [`0x3a9848fca4e910c708c9822ca1484167be81bbafcfaa78cfffdd3b118d1a7c2a`](https://sepolia.basescan.org/tx/0x3a9848fca4e910c708c9822ca1484167be81bbafcfaa78cfffdd3b118d1a7c2a) | [facilitator.log](payee-and-preflight/facilitator.log) |
| 2026-12-03 | Base Sepolia | Settlement of a payment under the "record" attestation policy | [`0x2b6a9df6c50c686047d79d8b84e92464d6f6f39540d5a539d498a5aedd96fcb1`](https://sepolia.basescan.org/tx/0x2b6a9df6c50c686047d79d8b84e92464d6f6f39540d5a539d498a5aedd96fcb1) | [facilitator.log](attestation/facilitator.log) |
| 2026-12-03 | Base Sepolia | Settlement of a payment with a valid owner attestation | [`0xb21ee44892d30d8540e72ef4f676b1e282062b151bb341eff021ad891ffb7672`](https://sepolia.basescan.org/tx/0xb21ee44892d30d8540e72ef4f676b1e282062b151bb341eff021ad891ffb7672) | [accept-receipt.json](attestation/accept-receipt.json) |
| 2026-12-03 | Base Sepolia | Settlement of an EVM payment beside the native ones | [`0xce944d68e9008065cf816d757e75d3bdce0eefaad82963246b5573eab6f60cdc`](https://sepolia.basescan.org/tx/0xce944d68e9008065cf816d757e75d3bdce0eefaad82963246b5573eab6f60cdc) | [receipts.jsonl](native-rail/native-payments/data/receipts/receipts.jsonl) |
| 2026-12-03 | Base Sepolia | Settlement of an EVM payment to a checked payee | [`0x74893c281dd81af92828e8d309cd711b3c2101c6c75ca6705cff0937dc43065f`](https://sepolia.basescan.org/tx/0x74893c281dd81af92828e8d309cd711b3c2101c6c75ca6705cff0937dc43065f) | [receipts.jsonl](native-rail/payee-and-onboarding/data/receipts/receipts.jsonl) |
| 2026-12-03 | Base Sepolia | Settlement of the EVM payment in the receipt-log run | [`0x97a5789eae1ec97c4602fc198edb33a02d945175295cd59bd806d31cd37cef0a`](https://sepolia.basescan.org/tx/0x97a5789eae1ec97c4602fc198edb33a02d945175295cd59bd806d31cd37cef0a) | [bundle-9806-tampered.json](receipt-log-and-bundles/bundle-9806-tampered.json) |
| 2026-12-03 | Base Sepolia | Test USDC moved to the attestation agent's key (funding) | [`0x40ce26605018547e766f20d1bbb7fa7438774e3791336c34d671a25c409ffc33`](https://sepolia.basescan.org/tx/0x40ce26605018547e766f20d1bbb7fa7438774e3791336c34d671a25c409ffc33) | [usdc-transfer-sent.txt](attestation/usdc-transfer-sent.txt) |
| 2026-12-03 | Concordium testnet | Anchor the seller's receipt-log head (entry 4) on Concordium | [`d0bb1b4ed285015be188cf586d561f790294250860c72aebe99097eb2ddb3d8a`](https://ccdexplorer.io/testnet/transaction/d0bb1b4ed285015be188cf586d561f790294250860c72aebe99097eb2ddb3d8a) | [anchor-1.json](receipt-log-and-bundles/anchor-1.json) |
| 2026-12-03 | Concordium testnet | Anchor the seller's receipt-log head (entry 7) on Concordium | [`8f8a617ad9408e3b3431ee8c6cb5caa48c3e66f4b7ee5b526be527cc8475b16f`](https://ccdexplorer.io/testnet/transaction/8f8a617ad9408e3b3431ee8c6cb5caa48c3e66f4b7ee5b526be527cc8475b16f) | [anchor-2.json](receipt-log-and-bundles/anchor-2.json) |
| 2026-12-03 | Concordium testnet | Bind the attestation agent's key | [`7167b2b3b19b6a755ed8fc228ac7d6d783e36d9c4767fea5c2847432fed3b059`](https://ccdexplorer.io/testnet/transaction/7167b2b3b19b6a755ed8fc228ac7d6d783e36d9c4767fea5c2847432fed3b059) | [bind.json](attestation/bind.json) |
| 2026-12-03 | Concordium testnet | Bind the seller's payee key | [`5483098cffb08c968338524438d4d9ab9092f3653b40a6a25dec008f67ae52fc`](https://ccdexplorer.io/testnet/transaction/5483098cffb08c968338524438d4d9ab9092f3653b40a6a25dec008f67ae52fc) | [tx1-bind.json](native-rail/payee-and-onboarding/tx1-bind.json) |
| 2026-12-03 | Concordium testnet | Create the owner account for the sponsored onboarding (a credential deployment) | [`384d3988355d0a5e803d32916257cf79995eec0c7a026a98eb6ca2239921ed4d`](https://ccdexplorer.io/testnet/transaction/384d3988355d0a5e803d32916257cf79995eec0c7a026a98eb6ca2239921ed4d) | its record is not published |
| 2026-12-03 | Concordium testnet | EUDemo faucet distribution to the agent's wallet (sent by the faucet service) | [`cd97f83650ce559b44f6c39b71de6f0f74e07013ceddd1b3a2e19c35832c574f`](https://ccdexplorer.io/testnet/transaction/cd97f83650ce559b44f6c39b71de6f0f74e07013ceddd1b3a2e19c35832c574f) | [faucet-W.txt](native-rail/native-payments/faucet-W.txt) |
| 2026-12-03 | Concordium testnet | EUDemo faucet distribution to the seller's account (sent by the faucet service) | [`68820be2105ad19a2da8973098bd35d302b63c128e379667583519d2c4e54d8f`](https://ccdexplorer.io/testnet/transaction/68820be2105ad19a2da8973098bd35d302b63c128e379667583519d2c4e54d8f) | [faucet-seller.txt](native-rail/native-payments/faucet-seller.txt) |
| 2026-12-03 | Concordium testnet | Native payment in CCD (sponsored transaction), accepted | [`a536b9d200248a19e908668439a993a80b3fcc11215b6a368ba9885640b57318`](https://ccdexplorer.io/testnet/transaction/a536b9d200248a19e908668439a993a80b3fcc11215b6a368ba9885640b57318) | [receipts.jsonl](native-rail/native-payments/data/receipts/receipts.jsonl) |
| 2026-12-03 | Concordium testnet | Native payment in CCD, in the receipt-log run | [`dc0830b22007cf5ff4a31eb1ccd337a0856c8cafd2c7ec699f4c3e6603ba8378`](https://ccdexplorer.io/testnet/transaction/dc0830b22007cf5ff4a31eb1ccd337a0856c8cafd2c7ec699f4c3e6603ba8378) | [bundle-9806-tampered.json](receipt-log-and-bundles/bundle-9806-tampered.json) |
| 2026-12-03 | Concordium testnet | Native payment in the EUDemo token (sponsored transaction), accepted | [`faac61af820c63db133dfae8ed47dae80ccb86e94196991390561fac7a298532`](https://ccdexplorer.io/testnet/transaction/faac61af820c63db133dfae8ed47dae80ccb86e94196991390561fac7a298532) | [receipts.jsonl](native-rail/native-payments/data2/receipts/receipts.jsonl) |
| 2026-12-03 | Concordium testnet | Native payment in the EUDemo token, in the receipt-log run | [`7853606982bbcb978bf6b5d29448cc941cb90647860781c5de105f2dd392121a`](https://ccdexplorer.io/testnet/transaction/7853606982bbcb978bf6b5d29448cc941cb90647860781c5de105f2dd392121a) | [bundle-9806-tampered.json](receipt-log-and-bundles/bundle-9806-tampered.json) |
| 2026-12-03 | Concordium testnet | Native payment to a payee that the agent checked first, accepted | [`3b49ac2cac38a2e7ba31152c49affda67aa4604da3c83919f624a65f0dfc8b46`](https://ccdexplorer.io/testnet/transaction/3b49ac2cac38a2e7ba31152c49affda67aa4604da3c83919f624a65f0dfc8b46) | [receipts.jsonl](native-rail/payee-and-onboarding/data/receipts/receipts.jsonl) |
| 2026-12-03 | Concordium testnet | Register the attestation agent | [`48c5799c03a90959664764548b8dd302912773df78f4e838105e2425f04cb035`](https://ccdexplorer.io/testnet/transaction/48c5799c03a90959664764548b8dd302912773df78f4e838105e2425f04cb035) | [register.json](attestation/register.json) |
| 2026-12-03 | Concordium testnet | Register the seller's agent | [`6e1f52a333797dc74f11bff19aeb3d43d08b22fb518e442fc5c5e3a0b7fafcbe`](https://ccdexplorer.io/testnet/transaction/6e1f52a333797dc74f11bff19aeb3d43d08b22fb518e442fc5c5e3a0b7fafcbe) | [tx2-register.json](native-rail/payee-and-onboarding/tx2-register.json) |
| 2026-12-03 | Concordium testnet | Set the native agent's own wallet (`setAgentWallet`) | [`17b7b240ae71105177331968dd69ed7ce8207c05148b6fac424e511f51145d51`](https://ccdexplorer.io/testnet/transaction/17b7b240ae71105177331968dd69ed7ce8207c05148b6fac424e511f51145d51) | [set-agent-wallet.txt](native-rail/native-payments/set-agent-wallet.txt) |
| 2026-12-03 | Concordium testnet | Sponsored bind for the new owner (the sponsor paid the fee) | [`8e110f1420ace49e198f40fba1771c875dd9d5eefdb5da495bb5f9057ac6e76b`](https://ccdexplorer.io/testnet/transaction/8e110f1420ace49e198f40fba1771c875dd9d5eefdb5da495bb5f9057ac6e76b) | [facilitator2.log](native-rail/payee-and-onboarding/logs/facilitator2.log) |
| 2026-12-03 | Concordium testnet | Sponsored registration of the new owner's agent | [`82fe03ac1ba09688242f288d1bacdde9ae01ff074251440a932c3523bbe4a339`](https://ccdexplorer.io/testnet/transaction/82fe03ac1ba09688242f288d1bacdde9ae01ff074251440a932c3523bbe4a339) | [facilitator2.log](native-rail/payee-and-onboarding/logs/facilitator2.log) |
| 2026-12-03 | Concordium testnet | Takeover experiment: register an agent after the revoke | [`901f870ec8defd0f31a6a6e349b1331c2ad5a3662b212c3945c6886410e3b96c`](https://ccdexplorer.io/testnet/transaction/901f870ec8defd0f31a6a6e349b1331c2ad5a3662b212c3945c6886410e3b96c) | [A-register-output.txt](displacement/A-register-output.txt) |
| 2026-12-03 | Concordium testnet | Takeover experiment: revoke the original agent | [`2701ec71a04dcc15d571c79f0190f4d576112e5049aef8178ea998b6492d8810`](https://ccdexplorer.io/testnet/transaction/2701ec71a04dcc15d571c79f0190f4d576112e5049aef8178ea998b6492d8810) | [A-revoke-output.txt](displacement/A-revoke-output.txt) |
| 2026-12-03 | Concordium testnet | Write the SHA-256 of the owner's presentation into the agent's metadata | [`efcfc4edef4acbcde0c41982def4d64f2034dbc7d27e1410f364529e56859274`](https://ccdexplorer.io/testnet/transaction/efcfc4edef4acbcde0c41982def4d64f2034dbc7d27e1410f364529e56859274) | [anchor-set.json](attestation/anchor-set.json) |
| 2026-12-04 | Base Sepolia | ERC-8004 `register` (agent 11050) | [`0x830cf5b851a240d1c5fa17fa8721e7fad13b2c74b4edd9985385924caef09004`](https://sepolia.basescan.org/tx/0x830cf5b851a240d1c5fa17fa8721e7fad13b2c74b4edd9985385924caef09004) | [base-sepolia-txs.jsonl](erc8004-link/base-sepolia-txs.jsonl) |
| 2026-12-04 | Base Sepolia | ERC-8004 `setAgentURI` (the demo card) | [`0xd78e282ba5a61f0e5d8e421a291f91b712c6f25349e4407c09b0e796ba2c9194`](https://sepolia.basescan.org/tx/0xd78e282ba5a61f0e5d8e421a291f91b712c6f25349e4407c09b0e796ba2c9194) | [base-sepolia-txs.jsonl](erc8004-link/base-sepolia-txs.jsonl) |
| 2026-12-04 | Base Sepolia | ERC-8004 `setAgentWallet` (the demo agent's key) | [`0x933899e0390138b68e8f4246f79839b232e47255bb7188d4f73341476b97b11d`](https://sepolia.basescan.org/tx/0x933899e0390138b68e8f4246f79839b232e47255bb7188d4f73341476b97b11d) | [base-sepolia-txs.jsonl](erc8004-link/base-sepolia-txs.jsonl) |
| 2026-12-04 | Concordium testnet | Set the demo agent's card URI and hash for the ERC-8004 link | [`4e6f65d872a601c1b4ae9a72f5b99a26cd6991c830a0bce9e22f048ea00426a7`](https://ccdexplorer.io/testnet/transaction/4e6f65d872a601c1b4ae9a72f5b99a26cd6991c830a0bce9e22f048ea00426a7) | [card-set-tx.json](erc8004-link/card-set-tx.json) |
| 2026-12-09 | Base Sepolia | Settlement of the payment of the live run (0.001 USDC) | [`0xd63abdbb2567840a8667305950c727a64c6c4145a3a678a999964eb03fd6e25f`](https://sepolia.basescan.org/tx/0xd63abdbb2567840a8667305950c727a64c6c4145a3a678a999964eb03fd6e25f) | [live-payment-receipt.json](live-run-2026-12-09/live-payment-receipt.json) |
| 2026-12-09 | Concordium testnet | Live run: bind the agent's key to the owner, fee paid by the sponsor | [`4d999a9420dddce63c631500ba2581a8b1bfcb93132d6ca9b91c6272e3a86cc1`](https://ccdexplorer.io/testnet/transaction/4d999a9420dddce63c631500ba2581a8b1bfcb93132d6ca9b91c6272e3a86cc1) | [README.md](live-run-2026-12-09/README.md) |
| 2026-12-09 | Concordium testnet | Live run: register the agent, fee paid by the sponsor | [`3999cb085b012791126f57584ea79377360aa4d2c5031b7bbb560e08ecfca81b`](https://ccdexplorer.io/testnet/transaction/3999cb085b012791126f57584ea79377360aa4d2c5031b7bbb560e08ecfca81b) | [README.md](live-run-2026-12-09/README.md) |
| 2026-12-09 | Concordium testnet | Live run: revoke the agent, fee paid by the sponsor | [`1abc187c8010a68a6dfbb6772908e1e779b887312d9b6d7cef95448049f9a525`](https://ccdexplorer.io/testnet/transaction/1abc187c8010a68a6dfbb6772908e1e779b887312d9b6d7cef95448049f9a525) | [README.md](live-run-2026-12-09/README.md) |
