# Allegedly Autonomous

An AI agent that pays from its own EVM key, for example on Base, is normally just an address. Allegedly Autonomous takes the address and signature that an x402 payment already carries, recovers the signer's public key, and looks that key up in the Concordium key registry (CIS-8) and agent registry (CIS-8004), reading straight from a Concordium node. It checks that a registered, active agent with a matching Concordium owner stands behind the key, and it records the result as a receipt that anyone can replay against the chain later.

This is traceability plus evidence, not enforcement. It cannot unmask the owner, freeze funds or stop a payment by itself. A receipt records what was resolved at one finalized block. It is not proof that a payment settled.

## Status

A hackathon entry in progress for the Concordium Trusted Agents Hackathon. It runs on Concordium testnet, with Base Sepolia for payments.

The testnet identity is self-asserted. The testnet identity provider issues an identity from a form filled with made-up attributes and checks no document, so on testnet "identity-backed owner" says nothing about a real person.

What exists today is the core library and the command line tool. The gate, binding, web and demo packages are placeholders.

## What is in the repo

| Path               | What it is                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`    | The library: x402 payment checks, key recovery, the chain reader, the resolver, receipts and replay. Runs in Node and in browsers. |
| `packages/cli`     | The `allegedly` command line tool: `resolve` and `replay`. Node only.                                                              |
| `packages/binding` | Placeholder for building the key binding.                                                                                          |
| `packages/gate`    | Placeholder for the seller-side payment gate.                                                                                      |
| `apps/web`         | Placeholder for the web app.                                                                                                       |
| `apps/demo`        | Placeholder for the demo.                                                                                                          |
| `spec/`            | The receipt JSON Schema, test vectors and a Python verifier.                                                                       |

## Quick start

You need Node 22 or newer and pnpm, which is provided through corepack.

```
corepack enable
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

The tests run offline against responses that were recorded from the live Concordium testnet. Other scripts: `pnpm typecheck` and `pnpm format:check`.

Two tests read the live testnet and are skipped by default. To run them, set `AA_CHAIN_TESTS=1` and set `AA_PAYER_KEY_FILE` to the path of an EVM key file whose key is bound to a live agent, then run `pnpm test`.

## Using the CLI

Build first, then run the tool from the repository root with `pnpm allegedly <command>`.

```
allegedly resolve <payment.json> --requirements <requirements.json> [--policy <policy.json>] [--out <receipt.json>] [--prior-token <hex>] [--now <unix seconds>]
allegedly replay <receipt.json> [--evm-rpc <url>] [--json]
```

`resolve` takes the decoded x402 payment payload (or the base64 text of the `PAYMENT-SIGNATURE` header) and the seller's payment requirements. It prints a receipt, or writes it to `--out`. The exit code is 0 if the payment is accepted, 1 if it is refused and 2 for bad usage.

`replay` recomputes everything in a receipt that can be recomputed, re-reads every chain read at the pinned block, and prints a pass, fail or skip for each check. The exit code is 0 if no check failed.

Settings come from environment variables. Values are paths or URLs, never keys. See `.env.example`.

| Variable                                            | Used for                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `AA_RECORDER_KEY_FILE`                              | Path to a key file. If set, `resolve` signs the receipt with that recorder key. |
| `AA_CONCORDIUM_GRPC_URL`, `AA_CONCORDIUM_GRPC_PORT` | Concordium node to read. Defaults to the public testnet node.                   |
| `AA_EVM_RPC_URL`                                    | EVM endpoint for the optional settlement check in `replay`.                     |

### Worked example: replay the recorded live receipt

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
  SKIP  settlement                               no settlement addendum
result: PASS
```

The same folder has the `payment.json` and `requirements.json` that produced the receipt. The payment's validity window has long closed, so resolving it now is refused as expired. To resolve it as of the time the receipt was made, pass that time with `--now`, using the `observedAtUnix` value from the receipt:

```
pnpm allegedly resolve packages/core/test/fixtures/live/payment.json \
  --requirements packages/core/test/fixtures/live/requirements.json \
  --now 1796162626
```

This reads the chain as it is now, so the verdict reflects the current registry state, and the receipt it prints will have a different block and id.

## Verifying receipts independently

A receipt does not have to be trusted. Everything needed to check one is public and documented in `spec/`.

- **Schema.** `spec/receipt-v1.schema.json` is a JSON Schema (draft 2020-12) for the receipt document: `v`, `id`, `body`, an optional `recorderSignature` and an optional `settlement` addendum. Numbers are strings throughout.
- **Id.** The id is the lowercase hex SHA-256 of the RFC 8785 canonical JSON of `body`, encoded as UTF-8. The settlement addendum is outside the hashed body, so adding it does not change the id.
- **Recorder signature.** If the body names a recorder, the signature is an EIP-191 `personal_sign` signature by that address over the UTF-8 string `allegedly-autonomous/receipt/v1:` followed by the id.
- **Test vectors.** `spec/vectors/receipt-v1.vectors.json` has bodies with their canonical text, canonical bytes and ids, plus one recorder message and signature. All values are synthetic.
- **Python verifier.** `spec/verify_vectors.py` reproduces the canonical text, bytes and ids using only the Python standard library:

  ```
  python3 -I spec/verify_vectors.py spec/vectors/receipt-v1.vectors.json
  ```

  It checks the canonical form and the hashing. It does not check signatures or the chain reads.

To check a receipt fully, a verifier recomputes the payment digest and signer, then re-runs each recorded contract read at the recorded finalized block on any Concordium node and compares the return bytes, and finally re-derives the verdict from those bytes. `allegedly replay` does exactly this.

A receipt is a resolution record. It shows that, at one finalized Concordium block, the key that signed an x402 authorization was or was not bound to an active registered agent with a matching owner. It does not show that any payment settled. The optional settlement addendum is unsigned, and `replay` can only confirm that the named EVM transaction used the same authorization nonce.

## Limits to know about

- Only payments signed by an ordinary EVM key (EIP-3009 `transferWithAuthorization`) can be resolved. Permit2 payments and smart contract wallet signatures (ERC-1271, ERC-6492) are refused as unsupported.
- A stolen key is accepted as the agent until its owner revokes the agent. Revocation shows up on the next read of a finalized block.
- The default registry addresses are the testnet deployment.
- The public testnet node rate-limits bursts. The reader spaces its calls and backs off on HTTP 429, and it refuses when it cannot read the chain.
