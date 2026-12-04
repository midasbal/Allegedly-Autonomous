// Which positions of a tool's result hold a value that THIS SOFTWARE computed, or that a core parser has already validated into a fixed
// format, and so may be returned as it is. Everything else is outside text and is wrapped (see untrusted.ts: wrapBySpec).
//
// A position is plain only when it is listed here AND the value matches the position's NARROW format: a hash, an address, a decimal
// amount, a block height, a token id, a CAIP-2 network, a date, or a member of a closed set (our own enum codes). A format here is never
// "identifier-shaped": `approve_this_payment_now` is the right shape for a word and the wrong value for every position below.
import { ATTESTATION_FAILURES, CARD_NOTICE, REGISTERED_READ_IDS } from '@allegedly-autonomous/core';
import type { Spec, Validator } from './untrusted.js';

const re =
  (pattern: RegExp, max = 256): Validator =>
  (text) =>
    text.length <= max && pattern.test(text);
const oneOf = (...values: readonly string[]): Validator => {
  const set = new Set(values);
  return (text) => set.has(text);
};
const or =
  (...validators: Validator[]): Validator =>
  (text) =>
    validators.some((v) => v(text));

// ---- narrow formats
const HEX64 = re(/^[0-9a-f]{64}$/);
const HEX0X = re(/^0x[0-9a-fA-F]{1,8000}$/, 8002);
const HEX_BYTES: Validator = (text) => text.length <= 400_000 && /^(?:[0-9a-f]{2})*$/.test(text);
const EVM_ADDRESS = re(/^0x[0-9a-fA-F]{40}$/);
const DECIMAL = re(/^(0|[1-9][0-9]{0,77})$/, 80);
const CCD_ACCOUNT = re(/^[1-9A-HJ-NP-Za-km-z]{50}$/);
const TOKEN_HEX = re(/^[0-9a-f]{16}$/);
const CAIP2 = re(/^(eip155:(0|[1-9][0-9]{0,19})|ccd:[0-9a-f]{32})$/);
const NAMESPACE = re(/^(eip155(:(0|[1-9][0-9]{0,19}))?|ccd-account)$/);
const DATE = re(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,14}Z$/);
const TX_HASH = re(/^(0x)?[0-9a-fA-F]{64}$/);
const HOST_PORT = re(/^[a-z0-9.-]{1,253}:[0-9]{1,5}$/, 260);
const BADGE_SHORT = re(/^[1-9A-HJ-NP-Za-km-z]{20,22}$/, 22);
const BADGE_CAIP19 = re(/^ccd:[0-9a-f]{32}\/cis-2:[1-9A-HJ-NP-Za-km-z]{20,22}$/, 100);
const BASE64 = re(/^[A-Za-z0-9+/]*={0,2}$/, 4_000_000);
const ASSET = or(EVM_ADDRESS, oneOf('CCD'));
const ACCOUNT_OR_EVM = or(CCD_ACCOUNT, EVM_ADDRESS);

// ---- closed sets (also used by the summary lines)
export const DECISIONS: ReadonlySet<string> = new Set(['accept', 'refuse']);
export const VERDICT_REASONS: ReadonlySet<string> = new Set([
  'accountable',
  'precheck_failed',
  'unsupported_signature',
  'signature_mismatch',
  'key_not_bound',
  'key_revoked',
  'key_bound_no_active_agent',
  'owner_mismatch',
  'pin_mismatch',
  'chain_read_failed',
  'rate_limited',
  'binding_conflict',
  'module_untrusted',
  'mandate_violation',
  'mandate_required',
  'attestation_required',
  'attestation_invalid',
  'token_claim_missing',
  'wallet_mismatch',
  'token_invalid',
]);
export const PAYEE_REASONS: ReadonlySet<string> = new Set([
  'accountable',
  'payee_not_advertised',
  'payee_rail_not_advertised',
  'payee_namespace_mismatch',
  'payee_key_mismatch',
  'payee_token_mismatch',
  'payee_other_network',
  'module_untrusted',
  'key_not_bound',
  'key_bound_no_active_agent',
  'key_revoked',
  'owner_mismatch',
  'binding_conflict',
  'wallet_mismatch',
]);
export const RAILS: ReadonlySet<string> = new Set(['evm', 'native']);
export const AGENT_STATUSES: ReadonlySet<string> = new Set(['Active', 'Revoked', 'not found']);
export const NETWORKS: ReadonlySet<string> = new Set(['testnet', 'mainnet']);
export const CHAIN_READ_KINDS: ReadonlySet<string> = new Set([
  'rate_limited',
  'network',
  'block_unavailable',
  'schema_unavailable',
  'invoke_failed',
  'unexpected_shape',
]);
const DETAIL_CODES = [
  'malformed_payload',
  'scheme_unsupported',
  'network_not_allowed',
  'network_mismatch',
  'asset_mismatch',
  'pay_to_mismatch',
  'amount_mismatch',
  'not_yet_valid',
  'expired',
  'nonce_shape',
  'address_shape',
  'missing_eip712_domain',
  'expiry_too_far',
  'sponsor_not_fee_payer',
  'sender_is_sponsor',
  'unsupported_transaction',
  'energy_too_high',
  'permit2',
  'erc6492',
  'non_ecdsa_length',
  'client',
  'payer',
  'capacity',
  'decimals_mismatch',
  'unknown_token',
  ...CHAIN_READ_KINDS,
  ...ATTESTATION_FAILURES,
];
const CHECK_RESULTS = oneOf('pass', 'fail', 'warn', 'skip');
const STATUS = oneOf('Active', 'Revoked');

// ---- the DSL
const P = (s: Validator): Spec => ({ s });
const O = (o: { readonly [key: string]: Spec }): Spec => ({ o });
const A = (a: Spec): Spec => ({ a });
/** A position this software defines whose value is text from the outside, always wrapped. */
const W: Spec = {};

const CONTRACT = O({ index: P(DECIMAL), subindex: P(DECIMAL) });
const BLOCK = O({ height: P(DECIMAL), hash: P(HEX64) });

export const VERDICT: Spec = O({
  decision: P(oneOf(...DECISIONS)),
  reason: P(oneOf(...VERDICT_REASONS)),
  detail: {
    s: oneOf(...DETAIL_CODES),
    o: {
      records: A(O({ namespace: P(NAMESPACE), owner: P(CCD_ACCOUNT), status: P(STATUS) })),
      registry: P(oneOf('keyRegistry', 'agentRegistry')),
      moduleRef: P(HEX64),
      field: P(oneOf('owner', 'token', 'malformed', 'expired', 'network', 'asset', 'max', 'payee')),
      expected: W,
      got: P(or(CCD_ACCOUNT, TOKEN_HEX)),
      kind: P(oneOf('crosscheck_disagreement')),
      endpoints: A(P(HOST_PORT)),
      pinned: P(HEX64),
      reported: P(HEX64),
    },
  },
});

const SELECTED = O({
  namespace: P(NAMESPACE),
  keyOwner: P(CCD_ACCOUNT),
  owner: P(CCD_ACCOUNT),
  tokenId: P(TOKEN_HEX),
});

const REQUIREMENTS = O({
  scheme: P(oneOf('exact')),
  network: P(CAIP2),
  asset: P(ASSET),
  amount: P(DECIMAL),
  payTo: P(ACCOUNT_OR_EVM),
  assetTransferMethod: P(oneOf('eip3009', 'permit2')),
  // the token's name and version come from the seller's requirements
  domain: O({ name: W, version: W }),
  feePayer: P(CCD_ACCOUNT),
  maxTimeoutSeconds: P(DECIMAL),
});

const PAYMENT = O({
  requirements: REQUIREMENTS,
  payloadKind: P(oneOf('evm-exact-eip3009', 'ccd-exact-sponsored-v1')),
  payloadForm: P(oneOf('eip3009', 'permit2', 'malformed', 'ccd-exact-sponsored-v1')),
  accepted: O({ network: P(CAIP2), asset: P(ASSET), payTo: P(ACCOUNT_OR_EVM), amount: P(DECIMAL) }),
  authorization: O({
    from: P(EVM_ADDRESS),
    to: P(EVM_ADDRESS),
    value: P(DECIMAL),
    validAfter: P(DECIMAL),
    validBefore: P(DECIMAL),
    nonce: P(HEX0X),
  }),
  signature: P(HEX0X),
  eip712: O({ chainId: P(DECIMAL), digest: P(HEX0X) }),
  tokenClaim: P(TOKEN_HEX),
  transaction: O({
    version: P(oneOf('1')),
    sender: P(CCD_ACCOUNT),
    nonce: P(DECIMAL),
    expiry: P(DECIMAL),
    energy: P(DECIMAL),
    numSignatures: P(DECIMAL),
    sponsor: P(CCD_ACCOUNT),
    sponsorNumSignatures: P(DECIMAL),
    kind: P(oneOf('ccd', 'plt')),
    asset: P(ASSET),
    toAddress: P(CCD_ACCOUNT),
    amount: P(DECIMAL),
    decimals: P(DECIMAL),
    operationsHex: P(HEX_BYTES),
    senderSignatures: A(O({ credential: P(DECIMAL), key: P(DECIMAL), signature: P(HEX_BYTES) })),
  }),
});

const READ = O({
  kind: P(oneOf('contract')),
  id: P(oneOf(...REGISTERED_READ_IDS)),
  contract: CONTRACT,
  contractName: P(oneOf('CIS-8', 'CIS-8004')),
  entrypoint: P(oneOf(...REGISTERED_READ_IDS, 'ownerOfKey')),
  moduleRef: P(HEX64),
  parameterHex: P(HEX_BYTES),
  returnHex: P(HEX_BYTES),
  namespace: P(NAMESPACE),
  key: P(oneOf('aa/mandate', 'aa/attestation')),
});

const RECEIPT_BODY = O({
  type: P(oneOf('allegedly-autonomous/receipt')),
  kind: P(oneOf('resolution')),
  notice: P(oneOf('Resolution receipt. Not proof of payment.')),
  observedAtUnix: P(DECIMAL),
  payment: PAYMENT,
  payer: O({
    kind: P(oneOf('evm-key', 'ccd-account')),
    publicKey: P(HEX_BYTES),
    address: P(ACCOUNT_OR_EVM),
    signature: P(oneOf('verified')),
  }),
  chain: O({
    network: P(CAIP2),
    genesisHash: P(HEX64),
    block: O({ hash: P(HEX64), height: P(DECIMAL), slotTime: P(DATE) }),
    keyRegistry: CONTRACT,
    agentRegistry: CONTRACT,
    nodes: A(
      O({
        endpoint: P(HOST_PORT),
        transport: P(oneOf('tls', 'plaintext')),
        role: P(oneOf('primary', 'failover', 'crosscheck')),
        agreed: {},
      }),
    ),
    untrustedModules: A(O({ registry: P(oneOf('keyRegistry', 'agentRegistry')), moduleRef: P(HEX64) })),
  }),
  binding: O({
    keyType: P(oneOf('secp256k1-compressed', 'ccd-account')),
    accepted: A(P(NAMESPACE)),
    matched: P(NAMESPACE),
  }),
  reads: A(READ),
  nodeReads: A(
    O({
      id: P(oneOf('accountByCredId', 'cryptographicParameters', 'blockInfo', 'accountKeys', 'tokenInfo')),
      blockHash: P(HEX64),
      credId: P(HEX_BYTES),
      account: P(CCD_ACCOUNT),
      tokenId: W,
      responseSha256: P(HEX64),
    }),
  ),
  decoded: O({
    matches: A(
      O({
        namespace: P(NAMESPACE),
        keyOwner: P(CCD_ACCOUNT),
        keyStatus: P(STATUS),
        agentOwner: P(CCD_ACCOUNT),
        agentStatus: P(STATUS),
        tokenId: P(TOKEN_HEX),
        via: P(oneOf('agent-wallet')),
      }),
    ),
    selected: SELECTED,
    agentUri: W,
    metadataHash: P(HEX64),
    agentWallet: P(CCD_ACCOUNT),
    mandate: O({
      status: P(oneOf('absent', 'stale', 'malformed', 'expired', 'valid')),
      valueHex: P(HEX_BYTES),
      ownerMatches: {},
    }),
  }),
  // the policy the caller supplied: its words are the caller's
  policy: O({
    id: W,
    version: W,
    allowedNetworks: A(P(CAIP2)),
    acceptNamespaces: A(P(NAMESPACE)),
    modules: P(oneOf('refuse', 'record')),
    mandate: P(oneOf('off', 'enforce', 'require')),
    attestation: P(oneOf('record', 'require')),
    pin: O({ expectedOwner: P(CCD_ACCOUNT), expectedToken: P(TOKEN_HEX), continuedFrom: P(EVM_ADDRESS) }),
  }),
  policyHash: P(HEX64),
  pin: O({
    result: P(oneOf('none', 'pass', 'fail', 'continued')),
    field: P(oneOf('owner', 'token')),
    expected: W,
    got: P(or(CCD_ACCOUNT, TOKEN_HEX)),
    previousSigner: P(EVM_ADDRESS),
  }),
  verdict: VERDICT,
  context: O({
    token: P(TOKEN_HEX),
    classification: P(oneOf('revoked', 'transferred', 'unlinked', 'unknown')),
    reason: W,
  }),
  settle: O({ mode: P(oneOf('reused', 'reread')), verifyReceiptId: P(HEX64) }),
  recorder: O({ address: P(EVM_ADDRESS), namespaces: A(P(NAMESPACE)) }),
});

const RECEIPT = O({
  v: P(oneOf('2')),
  id: P(HEX64),
  body: RECEIPT_BODY,
  recorderSignature: P(HEX0X),
  settlement: O({ network: P(CAIP2), transactionHash: P(TX_HASH) }),
});

// ---- check reports (replay and bundle): the names are ours, the details quote their input and are always wrapped
const FIXED_CHECK_NAMES = new Set([
  'agentLog.agrees',
  'agentLog.segment',
  'agentLog/entries',
  'anchors.online',
  'binding.accepted',
  'bundle.shape',
  'chain',
  'chain.block',
  'chain.genesis',
  'chain.nodes',
  'chain.registry',
  'log.anchors',
  'log.contains',
  'log.segment',
  'log/anchors',
  'log/entries',
  'manifest.signature',
  'module.ref',
  'modules.trusted',
  'parts.hashes',
  'payment.signature',
  'payment.signer',
  'payment.snapshot',
  'payment.verdict',
  'policy.hash',
  'reads.coverage',
  'receipt.id',
  'receipt.structure',
  'receipts',
  'receipts.recorder',
  'recorder.accountable',
  'recorder.signature',
  'replay.error',
  'settlement',
  'verdict.reevaluated',
]);
const READ_IDS = [...REGISTERED_READ_IDS].join('|');
const NODE_READ_CHECK =
  /^nodeRead\.(accountByCredId|cryptographicParameters|blockInfo|accountKeys|tokenInfo)$/;
const READ_CHECK = new RegExp(
  `^read\\.(${READ_IDS})(\\[(eip155(:(0|[1-9][0-9]{0,19}))?|ccd-account)\\])?(\\.(module|parameter|return|target))?$`,
);
/** A check name: one of ours, or a family whose variable part is a hash, a registered read id or a namespace. */
export const CHECK_NAME: Validator = (text) =>
  text.length <= 120 &&
  (FIXED_CHECK_NAMES.has(text) ||
    NODE_READ_CHECK.test(text) ||
    READ_CHECK.test(text) ||
    /^receipt\/[0-9a-f]{64}$/.test(text) ||
    /^replay:[0-9a-f]{12}$/.test(text));

const CHECKS = A(O({ name: P(CHECK_NAME), result: P(CHECK_RESULTS), detail: W }));

// ---- the six results
export const SPECS = {
  resolve_payment: O({
    network: P(oneOf(...NETWORKS)),
    verdict: VERDICT,
    receipt: RECEIPT,
    // the one exception: encoded bytes for replay_receipt, returned only on request (includeExact)
    receiptBase64: P(BASE64),
    signed: {},
    timeSource: P(oneOf('input', 'server')),
  }),
  replay_receipt: O({
    network: P(oneOf(...NETWORKS)),
    ok: {},
    receiptId: P(HEX64),
    checks: CHECKS,
  }),
  key_status: O({
    network: P(oneOf(...NETWORKS)),
    evmAddress: P(EVM_ADDRESS),
    publicKey: P(re(/^0[23][0-9a-f]{64}$/)),
    block: BLOCK,
    modules: A(O({ registry: P(oneOf('keyRegistry', 'agentRegistry')), moduleRef: P(HEX64), trusted: {} })),
    namespaces: A(P(NAMESPACE)),
    views: A(
      O({
        namespace: P(NAMESPACE),
        key: O({ owner: P(CCD_ACCOUNT), status: P(STATUS) }),
        agent: O({
          tokenId: P(TOKEN_HEX),
          owner: P(CCD_ACCOUNT),
          status: P(STATUS),
          agentWallet: P(CCD_ACCOUNT),
          hasExternalReference: {},
          revocationReason: W,
          revokedAt: W,
          agentUri: W,
          metadataHash: P(HEX64),
        }),
      }),
    ),
    selected: SELECTED,
    verdict: VERDICT,
    context: O({
      token: P(TOKEN_HEX),
      classification: P(oneOf('revoked', 'transferred', 'unlinked', 'unknown')),
      reason: W,
    }),
  }),
  check_payee: O({
    network: P(oneOf(...NETWORKS)),
    chosen: O({ network: P(CAIP2), asset: P(ASSET), amount: P(DECIMAL), payTo: P(ACCOUNT_OR_EVM) }),
    advertisement: O({ readable: {}, why: W }),
    payee: O({
      accountable: {},
      reason: P(oneOf(...PAYEE_REASONS)),
      rail: P(oneOf(...RAILS)),
      owner: P(CCD_ACCOUNT),
      token: P(TOKEN_HEX),
      namespace: P(NAMESPACE),
      block: BLOCK,
      readCount: {},
    }),
  }),
  check_card: O({
    network: P(oneOf(...NETWORKS)),
    evidence: O({
      kind: P(oneOf('agent-card-evidence')),
      reproducible: {},
      token: P(TOKEN_HEX),
      badgeString: O({ short: P(BADGE_SHORT), caip19: P(BADGE_CAIP19) }),
      block: BLOCK,
      fetchedAtUnix: {},
      agentStatus: P(STATUS),
      agentUri: W,
      metadataHash: P(HEX64),
      servedSha256: P(HEX64),
      match: {},
      badge: O({
        valid: {},
        active: {},
        hashMatch: {},
        namesThisToken: {},
        form: P(oneOf('extension', 'legacy')),
        issues: A(W),
      }),
      fetch: O({
        ok: {},
        error: P(
          oneOf(
            'bad_url',
            'not_https',
            'blocked_address',
            'dns_failed',
            'too_many_redirects',
            'too_large',
            'timeout',
            'http_status',
            'compressed',
            'network',
          ),
        ),
        detail: W,
        bytes: {},
        redirects: {},
        finalUrl: W,
      }),
      card: O({
        name: W,
        description: W,
        version: W,
        x402Support: {},
        active: {},
        services: A(O({ name: W, endpoint: W, version: W })),
        interfaces: A(W),
        skills: A(O({ id: W, name: W })),
        registrations: A(O({ agentId: W, agentRegistry: W })),
        badge: O({
          form: P(oneOf('extension', 'legacy')),
          tokenAddress: W,
          ownerAccount: W,
          cis8004: W,
          cis8: W,
        }),
      }),
      cardIssues: A(W),
      // the fixed sentence of this software that labels card evidence
      notice: P((text) => text === CARD_NOTICE),
    }),
  }),
  verify_bundle: O({
    mode: P(oneOf('online', 'offline')),
    network: P(oneOf(...NETWORKS)),
    ok: {},
    checks: CHECKS,
  }),
} as const satisfies Record<string, Spec>;
