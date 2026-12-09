// The Developer docs, first half: the architecture, running it, the receipt format and the registries. Every sentence is from the
// repository; the Source list of each page names the files. A number is never typed: it comes from the facts.

import { architectureMarkdown } from '../diagrams';
import type { DocsFacts } from '../facts';
import type { Page } from '../model';
import { MAINNET_SENTENCE } from '../../site';
import { callout, code, h2, h3, p, source, table, ul, visual } from './build';

const REASON_MEANING: Record<string, string> = {
  accountable: 'Accept. The payment resolves to an accountable agent. No detail.',
  precheck_failed:
    'Refused before any chain read: the payment did not meet the seller’s terms. A detail names which (malformed payload, an unsupported scheme, a network or asset or payee or amount that does not match, not yet valid, expired, and the native rail’s own).',
  unsupported_signature:
    'The signature is not an ordinary EOA signature: `permit2`, `erc6492` or `non_ecdsa_length`.',
  signature_mismatch:
    'The payment’s signature does not match the payer it states (EVM), or the sender’s signature does not verify against the account’s keys at the pinned block (native).',
  key_not_bound: 'No key record in any accepted namespace.',
  key_revoked: 'Key records exist and none is active.',
  key_bound_no_active_agent:
    'An active key, and no active agent of the same owner points to it (native: the agent is not active).',
  owner_mismatch: 'An active key whose active agent has another owner than the key’s.',
  pin_mismatch:
    'The configured pin on the owner or the token does not hold. The detail names the field, the expected value and the one found.',
  chain_read_failed:
    'The chain could not be read, so the gate refused rather than guess. The detail says why (rate limited, network, block unavailable, schema unavailable, invoke failed, unexpected shape, or a failed cross-check of two nodes).',
  rate_limited:
    'A seller throttled the request before reading the chain. An operator decision, not a finding. The detail is `client`, `payer` or `capacity`.',
  binding_conflict:
    'Two accepted namespaces hold key records with different owners, and at least one is active. The detail lists the records.',
  module_untrusted:
    'A registry runs a module outside the trusted set, and the policy refuses. Nothing was read from the registries.',
  mandate_violation:
    'The owner’s mandate is broken or unusable. The detail names the field: malformed, expired, network, asset, max or payee.',
  mandate_required: 'The policy requires a mandate and the agent has none, or a stale one.',
  attestation_required: 'The policy requires an owner attestation and the payment has none.',
  attestation_invalid: 'An attestation check failed. The detail is the name of the first failed check.',
  token_claim_missing: 'A native payment that names no agent token.',
  wallet_mismatch: 'Native: no agent for the token, or the agent’s registered wallet is not the sender.',
  token_invalid:
    'Native: a protocol-level token transfer that is not valid at the pinned block as written: `decimals_mismatch` or `unknown_token`.',
};

export function devPagesA(f: DocsFacts): Page[] {
  const testnet = f.networks.find((n) => n.name === 'testnet')!;
  const mainnet = f.networks.find((n) => n.name === 'mainnet')!;

  const architecture: Page = {
    slug: 'architecture',
    group: 'dev',
    title: 'Architecture',
    summary:
      'The real system as a drawing: your browser and its wallets, this site on Vercel, the public service on Railway, Concordium testnet and Base Sepolia, and what crosses each line.',
    blocks: [
      h2('The system'),
      p(
        'Five regions. Hover or focus a box or a numbered line to see what it is and what crosses it. The drawing is made from the code, and the Source list at the end of the page names the files.',
      ),
      visual('architecture', 'The architecture', architectureMarkdown(f)),
      h2('What runs where'),
      table(
        ['Part', 'Where', 'What it does'],
        [
          [
            'The app and the verifier',
            'Your browser',
            'Builds the sponsored transactions, checks the sponsor’s reply, reads Concordium itself and replays receipts. The only code that sees your wallets.',
          ],
          [
            'Pages, the forwarder and the node relay',
            'Vercel (this site)',
            'Serves the pages; passes the app’s named calls to the public service; passes read-only node calls on.',
          ],
          [
            'The seller and the gate',
            'Railway, one process',
            'The paid route, the gate, the receipt store and the endpoint for a receipt by its id.',
          ],
          [
            'The facilitator',
            'The same process, on loopback only',
            'Checks and settles the payment on Base Sepolia, and pays the gas.',
          ],
          [
            'The owner sponsor',
            'The same process',
            'Co-signs an owner’s registry calls as the fee payer, within limits and a budget.',
          ],
          [
            'The registries',
            'Concordium testnet',
            'The CIS-8 key registry and the CIS-8004 agent registry. Contracts; nobody in this project runs a server for them.',
          ],
          ['The token', 'Base Sepolia', 'USDC, moved by the authorization the agent’s key signed.'],
        ],
        'What runs where',
      ),
      h2('What is trusted, and what is not'),
      ul(
        'The browser trusts the **public Concordium node** for what it reads, the way a receipt’s replay does: node answers are not signed. The page pins the testnet genesis hash, so neither the node nor the relay can make it read another chain.',
        'The **forwarder** and the **service** trust each other through a shared secret in a header that only this site’s server sets. The secret authenticates the site’s server, not a visitor. The service believes the client address the forwarder reports only because the secret was present.',
        `The **service** holds the recorder, facilitator and sponsor keys and the shared secret, as environment variables. It never holds an owner key, an agent key or a seed: your keys stay in your wallets. It runs as one replica, because its state is a file on one volume.`,
        'The **sponsor** can be asked by anyone; its limits bound what a stranger can spend, and a signed request proves control of an account at that moment, not who the person is.',
      ),
      callout(
        'limit',
        'What the drawing does not show',
        'The site is a demonstration: it forwards only the calls the app makes, and the service’s other endpoints (the list of receipts, the receipt log and its anchors) are reachable on the service but not through the site.',
      ),
      source(
        'apps/web/src/lib/forward.ts',
        'apps/web/src/lib/node-relay.ts',
        'apps/web/src/lib/app/chain.ts',
        'apps/demo/src/public-main.ts',
        'apps/demo/src/public/sponsor.ts',
        'apps/demo/src/seller.ts',
        'apps/demo/src/facilitator.ts',
        'spec/threat-model.md',
      ),
    ],
  };

  const running: Page = {
    slug: 'running-locally',
    group: 'dev',
    title: 'Running locally',
    summary:
      'The real scripts and the environment variable names: install, build, test, the CLI, the web app, the demo seller and the public service. Names only, never values.',
    blocks: [
      h2('What you need'),
      ul(
        `Node ${f.node.replace('.x', '')} or newer, and pnpm, which comes through corepack. The repository pins the pnpm version in its \`packageManager\` field.`,
        'A clone of the repository. Nothing here needs a secret to build or to test.',
      ),
      h2('Install, build, test'),
      code(
        'bash',
        'corepack enable\npnpm install --frozen-lockfile\npnpm build\npnpm test',
        'From the repository root',
      ),
      p(
        'The tests run offline, against responses recorded from the live Concordium testnet. `pnpm typecheck` and `pnpm format:check` are the other scripts. Property-based tests use one fixed seed, which each file prints; `AA_FUZZ_SEED=<n>` changes it, and `AA_FUZZ_LONG=1` runs twenty times as many cases. Two tests read the live testnet and are skipped unless `AA_CHAIN_TESTS=1` is set together with `AA_PAYER_KEY_FILE`.',
      ),
      table(
        ['Script', 'What it runs'],
        [
          ['`pnpm build`', 'Builds every workspace package, the web app included.'],
          ['`pnpm test`', 'The whole test suite (`vitest run`).'],
          ['`pnpm typecheck`', 'Builds, then type-checks every package.'],
          [
            '`pnpm allegedly <command>`',
            'The command line verifier (build first): see [Command line verifier](/docs/command-line-verifier).',
          ],
          ['`pnpm test:chain`', 'The live-chain tests (`AA_CHAIN_TESTS=1`); read only.'],
          [
            '`pnpm test:live`, `pnpm test:live:bind`',
            'Opt-in scenarios that spend testnet money. They need key files named in `.env.example`.',
          ],
        ],
        'The root scripts',
      ),
      h2('The web app'),
      code(
        'bash',
        'pnpm --filter @allegedly-autonomous/web dev\npnpm --filter @allegedly-autonomous/web build\npnpm --filter @allegedly-autonomous/web start',
        'apps/web',
      ),
      p(
        'Without `AA_API_URL` and `AA_PROXY_SECRET` the forwarder answers `not_configured` (HTTP 503), and the app says its service is not connected. The pages, the docs and the verifier still work: the verifier reads Concordium itself.',
      ),
      h2('The demo seller, the facilitator and the agent'),
      code(
        'bash',
        '# the facilitator: its own key file, and its account needs Base Sepolia ETH for gas\nAA_FACILITATOR_KEY_FILE=<key file> AA_FACILITATOR_PAYTO_ALLOW=<seller address> pnpm --filter @allegedly-autonomous/demo facilitator\n# the seller\nAA_SELLER_PAY_TO=<address> AA_DATA_DIR=<directory> AA_RECORDER_KEY_FILE=<key file> pnpm --filter @allegedly-autonomous/demo seller\n# the agent\nAA_PAYER_KEY_FILE=<key file> pnpm --filter @allegedly-autonomous/demo agent http://127.0.0.1:4021/api/ping',
        'From the README',
      ),
      p(
        'The seller listens on loopback by default. The seller uses this repository’s own facilitator unless `AA_FACILITATOR=public`. The operator tool for the Concordium side is `pnpm --filter @allegedly-autonomous/demo ops` with `status`, `bind`, `register`, `revoke`, `set-reference`, `revoke-key` and `submit-proof`.',
      ),
      h2('The public service'),
      p(
        'The service the site talks to is one Node process on one port, with the seller, the gate, the facilitator (on a loopback listener) and the owner sponsor. It is run by `pnpm --filter @allegedly-autonomous/demo public`, or from the container: the Dockerfile builds it, runs it as an unprivileged user with its state in `/data`, and the container’s health check asks `GET /health`. It needs `AA_DATA_DIR`, `AA_SELLER_PAY_TO` and `AA_CCD_SPONSOR_ADDRESS`, and four secrets, each as a variable or as a file variable.',
      ),
      h2('Environment variables'),
      p(
        'Names and what each is for. Values are paths, URLs or secrets, and are never written in the repository.',
      ),
      h3('The chain reader and the command line (shared)'),
      table(
        ['Name', 'What it is for'],
        [
          [
            '`AA_CONCORDIUM_GRPC_URL`, `AA_CONCORDIUM_GRPC_PORT`',
            'The Concordium gRPC-web node to read. Defaults to the public testnet node.',
          ],
          ['`AA_CONCORDIUM_ENDPOINTS`', 'An ordered list of nodes, for failover.'],
          ['`AA_ALLOW_PLAINTEXT`', 'Allows plaintext node entries (otherwise refused).'],
          ['`AA_CROSSCHECK`', 'Confirms each pinned block with a second node (off by default).'],
          ['`AA_NODE_DEADLINE_MS`', 'The per-call deadline of a node.'],
          [
            '`AA_MODULES`, `AA_TRUSTED_MODULES_FILE`',
            'The module policy (`refuse` or `record`) and a file replacing the trusted module set.',
          ],
          ['`AA_PAYMENT_NETWORK`', 'The payment chain, as `eip155:<chain id>`.'],
          ['`AA_AGENT_KEY_FILE`', 'The agent’s EVM key file, for `bind sign` and `bind status --key-file`.'],
          [
            '`AA_RECORDER_KEY_FILE`',
            'The recorder key file. The gate also accepts `AA_RECORDER_KEY`; exactly one of the two.',
          ],
          ['`AA_EVM_RPC_URL`', 'A Base Sepolia endpoint for the settlement check of a replay.'],
        ],
        'Shared variables',
      ),
      h3('The seller'),
      table(
        ['Name', 'What it is for'],
        [
          [
            '`AA_SELLER_PAY_TO`, `AA_DATA_DIR`',
            'The address payments go to, and the directory for receipts, pins and state.',
          ],
          ['`AA_SELLER_HOST`, `AA_SELLER_PORT`', 'Where the seller listens.'],
          [
            '`AA_FACILITATOR`, `AA_FACILITATOR_URL`, `AA_FACILITATOR_AUTH_FILE`',
            'Which facilitator, its address, and the bearer token file.',
          ],
          [
            '`AA_CORS_ORIGINS`, `AA_TRUST_PROXY_HOPS`',
            'The browser origins allowed, and the reverse proxies in front.',
          ],
          [
            '`AA_TOFU`, `AA_MANDATE`, `AA_ADVERTISE`',
            'Trust on first use (`off`, `owner`, `owner+token`), the mandate policy, and the advertisement of the seller’s policy.',
          ],
          [
            '`AA_ATTESTATION`, `AA_ATTESTATION_REQUIREMENT_FILE`, `AA_ATTESTATION_MAX_ENTRIES`, `AA_ATTESTATION_MAX_BYTES`',
            'The attestation policy, what it must show, and the bounds of the upload store.',
          ],
          ['`AA_SELLER_PAYEE_AGENT`, `AA_SELLER_PAYEE_KEY`', 'The payee claim the seller advertises.'],
          [
            '`AA_RECEIPT_LOG`, `AA_LOG_ANCHOR_ADDRESS`, `AA_LOG_ANCHOR_KEY_FILE`, `AA_LOG_ANCHOR_EVERY`',
            'The receipt log and its anchoring on Concordium.',
          ],
          [
            '`AA_SELLER_CCD_PAY_TO`, `AA_SELLER_CCD_OFFERS`, `AA_SELLER_CCD_TIMEOUT`, `AA_CCD_NETWORK`',
            'The native Concordium rail.',
          ],
        ],
        'Seller variables',
      ),
      h3('The facilitator and the owner sponsor'),
      table(
        ['Name', 'What it is for'],
        [
          [
            '`AA_FACILITATOR_KEY_FILE`, `AA_FACILITATOR_HOST`, `AA_FACILITATOR_PORT`',
            'The facilitator’s gas key and where it listens.',
          ],
          [
            '`AA_FACILITATOR_PAYTO_ALLOW`, `AA_FACILITATOR_MAX_AMOUNT`',
            'The recipients it serves (`any` must be written out) and the cap of one payment.',
          ],
          [
            '`AA_CCD_SPONSOR_ADDRESS`, `AA_CCD_SPONSOR_KEY_FILE`, `AA_CCD_PAY_TO_ALLOW`, `AA_CCD_MAX_AMOUNT`, `AA_CCD_SPONSOR_MAX_SETTLEMENTS`, `AA_CCD_SPONSOR_MAX_FEE_MICROCCD`',
            'The native rail’s sponsor and its caps.',
          ],
          [
            '`AA_CCD_NODE`, `AA_CCD_NODE_TLS`',
            'The Concordium node the service reads, as `host:port`, and whether TLS is used.',
          ],
          [
            '`AA_OWNER_SPONSOR`, `AA_OWNER_SPONSOR_HOST`, `AA_OWNER_SPONSOR_PORT`, `AA_OWNER_SPONSOR_PER_ACCOUNT`, `AA_OWNER_SPONSOR_GLOBAL`, `AA_OWNER_SPONSOR_WINDOW_SECONDS`, `AA_OWNER_SPONSOR_MAX_FEE_MICROCCD`',
            'The owner sponsor that runs beside the facilitator.',
          ],
        ],
        'Facilitator and sponsor variables',
      ),
      h3('The agent and the operator tool'),
      table(
        ['Name', 'What it is for'],
        [
          [
            '`AA_PAYER_KEY_FILE`, `AA_AGENT_PREFLIGHT`, `AA_AGENT_PAYEE`, `AA_AGENT_LOG_FILE`',
            'The paying key, the preflight, the payee check and the agent’s own log.',
          ],
          ['`AA_AGENT_TOKEN`, `AA_ATTESTATION_FILE`', 'The agent token and the owner’s presentation file.'],
          [
            '`AA_AGENT_RAIL`, `AA_CCD_KEY_FILE`, `AA_CCD_ADDRESS`, `AA_CCD_ASSET`',
            'The native rail, from the agent’s side.',
          ],
          [
            '`AA_OPS_KEY_FILE`, `AA_OPS_PUBLIC_KEY`, `AA_OPS_SPONSOR_URL`, `AA_OPS_PIN_BOOK`',
            'The operator tool’s key, and the sponsor that pays for its transactions.',
          ],
        ],
        'Agent and operator variables',
      ),
      h3('The public service'),
      table(
        ['Name', 'What it is for'],
        [
          ['`AA_DATA_DIR`, `AA_SELLER_PAY_TO`, `AA_CCD_SPONSOR_ADDRESS`', 'Required.'],
          ['`PORT`, `HOST`', 'Where it listens.'],
          [
            '`AA_PROXY_SECRET`, `AA_FACILITATOR_KEY`, `AA_CCD_SPONSOR_KEY`, `AA_RECORDER_KEY`',
            'The four secrets. Each also has a `_FILE` form; exactly one of each pair. The value variables are removed from the process’s environment object once read.',
          ],
          [
            '`AA_RATE_CLIENT_PER_MINUTE`, `AA_RATE_ACCOUNT_PER_MINUTE`',
            'Requests a minute, per client address and per account.',
          ],
          [
            '`AA_SPONSOR_PER_ACCOUNT_PER_DAY`, `AA_SPONSOR_PER_CLIENT_PER_DAY`, `AA_SPONSOR_GLOBAL_PER_DAY`',
            'Sponsored transactions in a rolling day.',
          ],
          [
            '`AA_CHALLENGE_TTL_SECONDS`, `AA_CHALLENGES_MAX_OPEN`, `AA_CHALLENGES_MAX_PER_ACCOUNT`',
            'The lifetime and the number of open sponsor requests.',
          ],
          [
            '`AA_SPONSOR_DAILY_MAX_MICROCCD`, `AA_PAYMENT_MAX_AMOUNT`',
            'The daily sponsor budget, and the largest payment.',
          ],
          [
            '`AA_GAS_DAILY_MAX_WEI`, `AA_GAS_WORST_CASE_WEI`, `AA_GAS_DAILY_COUNT`',
            'The daily gas budget on Base Sepolia.',
          ],
        ],
        'Public service variables',
      ),
      h3('The web app'),
      table(
        ['Name', 'What it is for'],
        [
          [
            '`AA_API_URL`',
            'The base URL of the public service (https, or http for localhost). Server only: there is no `NEXT_PUBLIC` name.',
          ],
          [
            '`AA_PROXY_SECRET`',
            'The shared secret the site adds as a header. The same name as the service’s: set on both ends.',
          ],
          [
            '`AA_CCD_NODE_URL`',
            'The Concordium node the relay talks to (https only). Optional: defaults to the public testnet node.',
          ],
          [
            '`VERCEL`',
            'When it is `1`, the visitor’s address headers are believed. Anywhere else no address is forwarded.',
          ],
        ],
        'Web variables',
      ),
      callout(
        'note',
        'Where the names are written down',
        'The repository’s `.env.example` lists the names of the variables of every part, including the public service’s and the web app’s, with no values: the secrets are named there and left empty. The public service’s own checks of them are in `apps/demo/src/public/config.ts`.',
      ),
      source(
        'package.json',
        'README.md',
        '.env.example',
        'apps/demo/package.json',
        'apps/demo/Dockerfile',
        'apps/demo/src/public/config.ts',
        'apps/web/src/lib/forward.ts',
      ),
    ],
  };

  const receipt: Page = {
    slug: 'receipt-format-v2',
    group: 'dev',
    title: 'Receipt format v2',
    summary: `Every field of a version 2 receipt, its canonical form, its id, the recorder’s signature, the settlement addendum, the schema and its hash. Version 2 is frozen as of ${f.frozen}.`,
    blocks: [
      h2('Status and the freeze'),
      p(
        `Version 2 is frozen as of ${f.frozen}. Its fields, their meaning, the id rule and the recorder signature rule do not change, and any change is a new version with its own schema file (a verifier picks the schema from \`v\`). The schema is \`spec/receipt-v2.schema.json\`. Its SHA-256 is recorded in \`spec/receipt-v2.schema.sha256\`: the hash of the RFC 8785 canonical form of the parsed schema, so formatting does not matter and every word of every description does. A test fails if the schema changes.`,
      ),
      code('text', f.schemaSha256, 'The recorded hash of the v2 schema'),
      p(
        `There are ${f.n.receiptVectors} test vectors for version 2 (\`spec/vectors/receipt-v2.vectors.json\`). Their ids are recorded; vectors may be added, and none may change. An independent Python verifier in \`spec/\` checks the ids, the recorder messages and the decision rule against the TypeScript.`,
      ),
      h3('What version 2 gained over version 1'),
      table(
        ['Feature', 'Where it is'],
        [
          [
            'CAIP-2 namespaces: the gate reads every namespace its policy accepts and records the one it matched',
            '`binding` (`accepted`, `matched`, `keyType`), `policy.acceptNamespaces`, the reads of each namespace, one decoded match per namespace',
          ],
          ['Module pinning', 'the module reference of each read, `policy.modules`, `chain.untrustedModules`'],
          ['The owner mandate', '`decoded.mandate`, `policy.mandate`'],
          [
            'The owner attribute attestation',
            '`decoded.attestation`, `policy.attestationRequirement`; the presentation’s hash, never the presentation',
          ],
          [
            'The native Concordium rail',
            'a payer of kind `ccd-account`, `nodeReads`, the token claim, the agent wallet fields of `decoded`',
          ],
          [
            'The recorder’s namespaces',
            '`recorder.namespaces`: a replay resolves the recorder’s own key in these, whatever the rail',
          ],
        ],
        'What version 2 gained',
      ),
      h2('The top level'),
      table(
        ['Field', 'Rule', 'Meaning'],
        [
          [
            '`v`',
            'the string `2`; required',
            'The version. A verifier reads it first and applies only that version’s schema, recorder prefix and decision rules.',
          ],
          [
            '`id`',
            '64 lowercase hex; required',
            'The SHA-256 of the RFC 8785 canonical UTF-8 form of `body`.',
          ],
          ['`body`', 'object; required', 'The hashed content. Every field below.'],
          [
            '`recorderSignature`',
            '`0x` and 130 hex; optional',
            'The recorder’s EIP-191 `personal_sign` signature. If present, `body.recorder` must be too.',
          ],
          [
            '`settlement`',
            '`{network, transactionHash}`; optional',
            'The unsigned addendum, outside the hashed body.',
          ],
          [
            '`attachments`',
            'object; optional',
            'Data a replay needs that is outside the body and the id. Today only the presentation an attestation check ran on; the body holds its SHA-256.',
          ],
        ],
        'The top-level fields',
      ),
      h2('The body'),
      p(
        'All required unless marked optional. A receipt holds no JSON number: every integer is a decimal string.',
      ),
      table(
        ['Field', 'Meaning'],
        [
          [
            '`type`, `kind`, `notice`',
            '`allegedly-autonomous/receipt`, `resolution`, and the sentence “Resolution receipt. Not proof of payment.”',
          ],
          [
            '`observedAtUnix`',
            'The clock the resolver used. The prechecks that depend on time (not yet valid, expired) reproduce against it.',
          ],
          ['`payment`', 'The payment as received, in one of two shapes (below).'],
          [
            '`payer`',
            'Who signed the payment: `{kind: "evm-key", publicKey, address}` with the key recovered from the signature, or `{kind: "ccd-account", address, signature: "verified"}` for a native payment, or null if not reached.',
          ],
          [
            '`chain`',
            'Null when no chain was read; otherwise the network, the genesis hash, the one finalized block, the two registries, and optionally the nodes read from (informational).',
          ],
          [
            '`binding`',
            '`{keyType, accepted, matched}`: the namespaces accepted, in policy order, and the one the decision selected (or null).',
          ],
          [
            '`reads`',
            'The contract reads made, each with its target, its module reference, the parameter bytes sent and the return bytes received.',
          ],
          [
            '`nodeReads` (optional)',
            'Reads of the node that are not contract calls (an account’s keys, the chain’s parameters): the response is not stored, its hash is.',
          ],
          [
            '`decoded`',
            'What the reads decode to: one match per accepted namespace, the selection, the agent’s URI, metadata hash and wallet, and optionally the mandate and the attestation.',
          ],
          [
            '`policy`, `policyHash`',
            'The policy the verdict was made under, as the effective list (never a default marker), and its SHA-256.',
          ],
          [
            '`pin`',
            'The result of the trust-on-first-use or static pin: `none`, `pass`, `fail` or `continued`.',
          ],
          ['`verdict`', '`{decision, reason, detail?}`: see the reasons below.'],
          [
            '`context` (optional)',
            'For a refusal: the agent token and a classification of what became of it (`revoked`, `transferred`, `unlinked`, `unknown`). Context, not a verdict.',
          ],
          [
            '`settle` (optional)',
            'Present only on a receipt made when the seller re-checked a verified payment just before settling it: `{mode, verifyReceiptId}`, with `mode` `reused` or `reread`.',
          ],
          ['`recorder` (optional)', '`{address, namespaces?}`: who signs, and where its key is bound.'],
        ],
        'The body',
      ),
      h3('The payment'),
      p(
        'Two shapes, by `payloadKind`. The EVM shape (`evm-exact-eip3009`) has the seller’s `requirements`, what the payer said it `accepted`, the EIP-3009 `authorization` (`from`, `to`, `value`, `validAfter`, `validBefore`, `nonce`), the `signature`, and the `eip712` chain id and digest. The native shape (`ccd-exact-sponsored-v1`) records the strictly decoded sponsored transaction, the token claim and the sender’s signatures. `payloadForm` records what the payload turned out to be, even when it was refused before any chain read.',
      ),
      h3('The chain, the reads and what they decode to'),
      p(
        `\`chain.network\` is \`ccd:\` and the first 32 hex characters of the genesis hash. \`chain.block\` is \`{hash, height, slotTime}\`. Each read has an id (\`ownerOfKey\`, \`agentByExternalReference\`, \`agentOf\`, \`getMetadata\`, \`getAgentWallet\`), a namespace on key lookups, and the raw \`parameterHex\` and \`returnHex\`; a replay makes the same call at the same block and compares the bytes. \`decoded.matches\` has one entry per accepted namespace with \`keyOwner\`, \`keyStatus\`, \`agentOwner\`, \`agentStatus\` and \`tokenId\`, and \`decoded.selected\` is the match that counted, or null.`,
      ),
      h2('The canonical form and the id'),
      p(
        'The canonical form is RFC 8785 (the JSON Canonicalization Scheme), after a guard that admits only strings, booleans, finite numbers, null, arrays and plain objects. The id is the lowercase hex SHA-256 of the canonical UTF-8 bytes of `body`. Everything in `body` is hashed, including `recorder`, so the recorder’s address must be in the body before it is hashed. `recorderSignature`, `settlement` and `attachments` are not in the body, so adding them does not change the id.',
      ),
      h2('The recorder signature'),
      p(
        'The recorder signs, with an EIP-191 `personal_sign` by its secp256k1 key, the UTF-8 text `allegedly-autonomous/receipt/v2:` followed at once by the 64-hex id. The version-1 prefix is different, so a signature cannot move between versions. A replay recovers the signer and requires it to equal `body.recorder.address`, and then looks the recorder’s own key up in the key registry (`recorder.accountable`). The signature says that the recorder vouches for the id. It does not say that the payment settled.',
      ),
      h2('The settlement addendum'),
      p(
        'Shape `{network, transactionHash}`: an EVM transaction hash is `0x` and 64 hex, a Concordium one is 64 hex. It is outside the hashed body and unsigned. For an EVM receipt, a replay with an endpoint fetches the transaction and requires a successful status and a log from the asset contract of the `AuthorizationUsed` event for this authorizer and nonce. For a native receipt, a replay reads the transaction from the node and requires it to be finalized, successful, and the same sender, recipient, amount, asset and sponsor.',
      ),
      h2('The verdict reasons'),
      p(
        `The verdict is \`accountable\` only with decision \`accept\` and no detail; every other reason is a refusal. There are ${f.n.verdictReasons} reasons:`,
      ),
      table(
        ['Reason', 'Meaning'],
        f.verdictReasons.map((r) => [`\`${r}\``, REASON_MEANING[r] ?? '']),
        'The verdict reasons',
      ),
      h2('What a replay checks'),
      p(
        'In the order made. A receipt that is not in the form its version requires stops at the first check, `receipt.structure`, before any chain read.',
      ),
      table(
        ['Check', 'What it does'],
        [
          [
            '`receipt.id`, `policy.hash`',
            'Recomputes the id from the body and the policy hash from the policy.',
          ],
          [
            '`payment.snapshot`, `payment.signer`, `payment.verdict`',
            'Rebuilds the payment from what is recorded (the EIP-712 digest included), recovers the signer, and reproduces the payment-level outcome.',
          ],
          ['`binding.accepted`', 'The accepted namespaces equal the policy’s.'],
          [
            '`chain.registry`, `chain.genesis`, `chain.block`',
            'The registries are the verifier’s trusted ones (a warning if not), the node is on the named network, and the block is finalized with the recorded height and time.',
          ],
          ['`chain.nodes`', 'Informational: where the reads came from. Always a skip.'],
          [
            '`modules.trusted`',
            'Every module the reads touch is in the trusted set (a warning if not; the reads are still checked byte for byte).',
          ],
          [
            '`read.<id>[<namespace>].target`, `.module`, `.parameter`, `.return`',
            'For each read: the right contract entrypoint, the right module, the parameter rebuilt from the recovered key, and byte-identical return bytes at the pinned block.',
          ],
          ['`reads.coverage`', 'Every accepted namespace was read for both the key and the agent.'],
          [
            '`verdict.reevaluated`',
            'The verdict, the pin, the decoded fields and the matched namespace reproduce from the recorded bytes.',
          ],
          [
            '`recorder.signature`, `recorder.accountable`',
            'The signature verifies; the recorder’s own key is looked up in the registries at the same block (a warning if it is not an accountable agent).',
          ],
          ['`settlement`', 'As above, when an endpoint or a node can answer; a skip otherwise.'],
        ],
        'The checks of a replay',
      ),
      p(
        'The warnings and skips each have a plain sentence, listed on [Verifying a receipt](/docs/verifying-a-receipt).',
      ),
      source(
        'spec/receipt-v2.schema.json',
        'spec/receipt-v2.schema.sha256',
        'spec/receipt-v2-history.md',
        'packages/core/src/receipt.ts',
        'packages/core/src/types-v2.ts',
        'packages/core/src/replay-v2.ts',
      ),
    ],
  };

  const registries: Page = {
    slug: 'registries-and-addresses',
    group: 'dev',
    title: 'Registries and addresses',
    summary:
      'The CIS-8 key registry and the CIS-8004 agent registry: their indices on testnet and mainnet, the trusted module references, the genesis hashes and the namespaces.',
    blocks: [
      h2('The two registries'),
      p(
        'The **CIS-8 key registry** names a key by its type, its namespace and its public key, and records the Concordium account that owns it and whether the binding is active. The **CIS-8004 agent registry** registers agents, points each at a key by an external reference, and records the agent’s owner and whether it is active or revoked. A verdict reads both at one finalized block.',
      ),
      h2('Where they are'),
      table(
        ['', 'Testnet', 'Mainnet'],
        [
          [
            'CIS-8 key registry (index, subindex)',
            `\`${testnet.keyRegistry.index},${testnet.keyRegistry.subindex}\``,
            `\`${mainnet.keyRegistry.index},${mainnet.keyRegistry.subindex}\``,
          ],
          [
            'CIS-8004 agent registry (index, subindex)',
            `\`${testnet.agentRegistry.index},${testnet.agentRegistry.subindex}\``,
            `\`${mainnet.agentRegistry.index},${mainnet.agentRegistry.subindex}\``,
          ],
          ['Genesis hash', `\`${testnet.genesisHash}\``, `\`${mainnet.genesisHash}\``],
          ['Public node', `\`${testnet.endpoints.join(', ')}\``, `\`${mainnet.endpoints.join(', ')}\``],
          [
            'Default EVM chain for a key read',
            `${testnet.defaultEvmChain} (Base Sepolia)`,
            `${mainnet.defaultEvmChain} (Ethereum)`,
          ],
          [
            'What this project does there',
            'Binds, registers, revokes, pays, and writes receipts.',
            'Reads only. Nothing is bound, registered or sent.',
          ],
        ],
        'The registries by network',
      ),
      callout(
        'note',
        'What the project does on mainnet',
        `${MAINNET_SENTENCE} The code knows the mainnet registries (\`allegedly key status --network mainnet\`, and the \`modules\` and \`card\` commands read them); \`allegedly bind\` refuses \`--network mainnet\`, and the gate’s default registry addresses are the testnet deployment.`,
      ),
      h2('Module references'),
      p(
        'A registry contract can be upgraded by its admin, so a verdict also reads the module reference each registry runs and compares it with a trusted set. A registry running a module outside the set refuses the payment with `module_untrusted`, and a replay warns. The trusted set is written in the code, one entry per registry, with a note of when it was read in full from a node; a file can replace it (`AA_TRUSTED_MODULES_FILE`).',
      ),
      table(
        ['Registry', 'Trusted module reference (both networks)'],
        [
          ['CIS-8 key registry', `\`${testnet.trustedKeyModules.join('`, `')}\``],
          ['CIS-8004 agent registry', `\`${testnet.trustedAgentModules.join('`, `')}\``],
        ],
        'The trusted modules',
      ),
      p(
        '`allegedly modules` prints the module each registry runs now next to the trusted set, and exits 1 if one is not trusted. It is how an operator reviews an upgrade.',
      ),
      h2('Namespaces'),
      p(
        'The key registry names a key by `{key type, namespace, public key}`, so two namespaces are two independent keys. Namespaces are written in CAIP-2: `eip155:<chain id>`. New bindings use the chain of the payment, `eip155:84532` for Base Sepolia. The bare `eip155` of the first deployments is legacy: it is still read, and it is written only with an explicit flag.',
      ),
      ul(
        'A gate accepts an ordered list of namespaces (`policy.acceptNamespaces`), most specific first. By default it is `eip155:<payment chain>` and then `eip155`. A policy may list up to six.',
        'It reads both registries for every accepted namespace at one pinned finalized block.',
        'If two accepted namespaces hold key records with different owners and at least one is active, it refuses `binding_conflict`. Otherwise it selects the most specific namespace that has an active key and an active agent with the same owner.',
        'On the native rail the pseudo-namespace `ccd-account` stands for a payer that is an account: no key is looked up.',
      ),
      p(
        'In a receipt, the Concordium chain is written `ccd:` followed by the first 32 hex characters of the genesis hash. A receipt’s `chain.keyRegistry` and `chain.agentRegistry` name the registries it read; a replay compares them with the ones it trusts and warns if they differ.',
      ),
      source(
        'packages/core/src/networks.ts',
        'packages/core/src/registry.ts',
        'packages/core/src/namespaces.ts',
        'packages/core/src/decide-v2.ts',
      ),
    ],
  };

  return [architecture, running, receipt, registries];
}
