# The live run of 9 December 2026

Two receipts from the first complete manual run on the live site, with real wallets (the Concordium Wallet for Web and MetaMask), against the public service. Every step of the app passed. They are kept here unchanged, with what it takes to check them yourself, and they are the verifier's samples S5 and S6 (`/app/verify`).

## Where they come from

Both were read with `GET /receipts/<id>` on the public service (the seller's endpoint that returns a stored receipt by its id) on 9 December 2026, and the copies the files here were made from were written at about 15:38 UTC. The run itself took place between about 15:20 and 15:30 UTC (the two receipts read finalized blocks at 15:23 and 15:27 UTC). The files are the bytes the service sent, not edited, not reformatted and not re-signed (their SHA-256 is below, and the folder's `manifest.json` records it).

| File | Receipt id | Verdict | Finalized block it reads | SHA-256 of the file |
| --- | --- | --- | --- | --- |
| [live-payment-receipt.json](live-payment-receipt.json) | `4777cac78b25fc89c2d24f0bcdfe5360c55a28a2d52e77b261947db7391d1142` | accept, accountable | 51885182, slot time 2026-12-09T15:23:52.361Z | `285bac837334ba63615fbe74c8a6539d690246a8a6188bbde3c39a6f20352277` |
| [live-refusal-receipt.json](live-refusal-receipt.json) | `655f0d33d6672ee33ed0525486bef2ee399bbf271c8468498593681d044e826f` | refuse, key_bound_no_active_agent | 51885280, slot time 2026-12-09T15:27:08.361Z | `b4e4fc876e408fafe04bb22d5f53ecdd1ad93ae2acce40ca8da61e3269ab769f` |

Both are receipt version 2, signed by the recorder `0xde14d2E731dD2a0d06270dC89D7280be0C9eA1d6`, and both are about the same payer key `0xEF15cc007C244B208892BbDf3c898e1844EdDF1e`, whose owner on Concordium is the account `3KQ3JmhB4dHvroZDZX62qLLkJZxeJwaHUSdjeRGM7JyNHByfhw`.

## The transactions

| Chain | What | Transaction |
| --- | --- | --- |
| Base Sepolia | The settlement of the 0.001 USDC payment, named by the payment receipt's settlement addendum | [`0xd63abdbb2567840a8667305950c727a64c6c4145a3a678a999964eb03fd6e25f`](https://sepolia.basescan.org/tx/0xd63abdbb2567840a8667305950c727a64c6c4145a3a678a999964eb03fd6e25f) |
| Concordium testnet | Bind the agent's key to the owner (`CIS-8.registerExternalKey`), fee paid by the sponsor | [`4d999a9420dddce63c631500ba2581a8b1bfcb93132d6ca9b91c6272e3a86cc1`](https://ccdexplorer.io/testnet/transaction/4d999a9420dddce63c631500ba2581a8b1bfcb93132d6ca9b91c6272e3a86cc1) |
| Concordium testnet | Register the agent (`CIS-8004.register`, which reads `CIS-8.ownerOfKey` first), fee paid by the sponsor | [`3999cb085b012791126f57584ea79377360aa4d2c5031b7bbb560e08ecfca81b`](https://ccdexplorer.io/testnet/transaction/3999cb085b012791126f57584ea79377360aa4d2c5031b7bbb560e08ecfca81b) |
| Concordium testnet | Revoke the agent (`CIS-8004.revoke`), fee paid by the sponsor | [`1abc187c8010a68a6dfbb6772908e1e779b887312d9b6d7cef95448049f9a525`](https://ccdexplorer.io/testnet/transaction/1abc187c8010a68a6dfbb6772908e1e779b887312d9b6d7cef95448049f9a525) |

All three Concordium transactions were read back from a testnet node for this folder: each is finalized, each is an account transaction of the type update from the owner account above, and each names the entrypoint in the table.

**No money moved for the refusal.** The refusal receipt has no settlement addendum: the seller refused before any settlement was attempted, so no transaction on Base Sepolia belongs to it and no USDC moved for it. The settlement above is the payment these receipts are about. The refusal receipt is a resolution receipt: it says what the registries showed at its block (the key is bound to the owner, and no active agent stands behind it, because the agent was revoked), not that anything was paid.

## What was checked, and the outputs

| Check | How | Output |
| --- | --- | --- |
| The id of each receipt is the hash of its body, and the recorder's signature verifies (offline, no chain read) | the core's `receiptId` and `verifyRecorderSignature` | [live-offline-verify.txt](live-offline-verify.txt): both ids match, both signatures are valid |
| The payment receipt, replayed live against Concordium testnet, with the Base Sepolia settlement checked | `allegedly replay live-payment-receipt.json --evm-rpc https://sepolia.base.org` | [live-payment-replay-online.txt](live-payment-replay-online.txt): 35 pass, 1 skip (`chain.nodes`, informational), 0 warn, 0 fail |
| The refusal receipt, replayed live against Concordium testnet | `allegedly replay live-refusal-receipt.json` | [live-refusal-replay-online.txt](live-refusal-replay-online.txt): 34 pass, 2 skip (`chain.nodes`, and `settlement` because there is none), 0 warn, 0 fail |

The first online replay of the refusal receipt had one failed check, `recorder.accountable`: the public node did not answer within the verifier's 5 second limit (a network failure, not a finding about the receipt). It is kept as it was, in [live-refusal-replay-online-first-attempt-node-timeout.txt](live-refusal-replay-online-first-attempt-node-timeout.txt), and the replay was run again, which is the output above. The same replay in the browser, at `/app/verify`, makes the same checks.

## What these two show, and what they do not

They show that a payment made by a key bound to an owner resolves to that owner, and that the same key is refused once its agent is revoked, with a receipt each time that anyone can replay without trusting the service. They do not show that the payment was a good idea, that the owner is a verified human, or that the registries they read are the right ones: a replay agrees with the registries a receipt names, and that is all it says.
