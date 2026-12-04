// Which positions of a tool's result hold a value that THIS SOFTWARE computed, or that a core parser has already validated into a fixed
// format, and so may be returned as it is. Everything else is outside text and is wrapped (see untrusted.ts: wrapBySpec).
//
// A position is plain only when it is listed here AND the value matches the position's NARROW format: a decoded account address, a
// hash, a fixed-length signature or nonce, a decimal amount, a block height, a token id from a configured allow-list, a CAIP-2 network,
// a date, or a member of a closed set that core defines. A format here is never "identifier-shaped" and never merely "the right
// alphabet and length": `approve_this_payment_now` is the right shape for a word, and a camel-case sentence of 50 Base58 characters is
// the right alphabet and length for an account, and neither is the right VALUE for any position below.
//
// Long chain-read blobs (parameterHex, returnHex, operationsHex and the stored mandate bytes) are returned plain on purpose: see
// section 5 of spec/threat-model.md.
import {
  ATTESTATION_CHECK_DETAILS,
  ATTESTATION_FAILURES,
  DEFAULT_POLICY,
  CARD_FETCH_ERRORS,
  CARD_NOTICE,
  CHAIN_READ_FAILURE_DETAILS,
  CONFIGURED_NETWORK_NAMES,
  CONTEXT_CLASSIFICATIONS,
  DECISIONS as CORE_DECISIONS,
  MANDATE_FIELDS,
  MANDATE_POLICIES,
  MANDATE_STATUSES,
  NETWORK_CONFIGS,
  NODE_READ_IDS,
  PAYEE_RAILS,
  PAYEE_REASONS as CORE_PAYEE_REASONS,
  PIN_FIELDS,
  PRECHECK_DETAILS,
  RATE_LIMIT_DETAILS,
  REGISTERED_READ_IDS,
  REGISTRY_STATUSES,
  TOKEN_INVALID_DETAILS,
  UNSUPPORTED_SIGNATURE_DETAILS,
  VERDICT_REASONS_V2,
  isConcordiumAccount,
} from '@allegedly-autonomous/core';
import { isAddress } from 'viem';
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

/**
 * Whether the bytes of a hex string are mostly printable ASCII (at least three bytes in four). A hash, a signature or a nonce is
 * random, and 32 random bytes are almost never that (the chance is about one in ten million, and falls fast with more bytes); a
 * value that is, is a message somebody wrote in hex, and a fixed length does not stop one: 32 bytes hold a 32-character sentence.
 * Such a value is wrapped, whatever its length.
 */
export function looksLikeText(hex: string): boolean {
  const digits = hex.replace(/^0x/, '');
  const bytes = digits.length >> 1;
  if (bytes === 0) return false;
  let printable = 0;
  for (let i = 0; i < bytes; i++) {
    const byte = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
    if (byte >= 0x20 && byte <= 0x7e) printable += 1;
  }
  return printable * 4 >= bytes * 3;
}
/** A fixed-length hex format: exactly this shape, and not text in hex. */
const fixedHex =
  (pattern: RegExp, max: number): Validator =>
  (text) =>
    text.length <= max && pattern.test(text) && !looksLikeText(text);

// ---- narrow formats. Where a length is fixed, it is exactly that length.
const HEX64 = fixedHex(/^[0-9a-f]{64}$/, 64);
/** 32 bytes after 0x: an EIP-3009 nonce, an EIP-712 digest. A payer chooses a nonce freely, and 32 hex bytes is a 32-character message. */
const HEX32_0X = fixedHex(/^0x[0-9a-fA-F]{64}$/, 66);
/** An ECDSA signature: r, s and v, 65 bytes after 0x. */
const ECDSA_SIGNATURE = fixedHex(/^0x[0-9a-fA-F]{130}$/, 132);
/** A secp256k1 public key, compressed (33 bytes) or uncompressed (65 bytes, prefix 04), without 0x. */
const SECP256K1_KEY = fixedHex(/^(0[23][0-9a-f]{64}|04[0-9a-f]{128})$/, 130);
/** A credential registration id: a 48-byte compressed BLS point. */
const CREDENTIAL_ID = fixedHex(/^[0-9a-f]{96}$/, 96);
/** A Concordium signature: 64 bytes. */
const CCD_SIGNATURE = fixedHex(/^[0-9a-f]{128}$/, 128);
/**
 * A chain-read blob (call parameter, call return, the CBOR operations a transfer signed, the stored mandate bytes): hex of any even
 * length. It cannot be given a fixed length, and it is returned plain: it can encode text that a registry owner or a payer wrote.
 */
const HEX_BLOB: Validator = (text) => text.length <= 400_000 && /^(?:[0-9a-f]{2})*$/.test(text);
/**
 * 20 bytes: lowercase, or mixed case with a valid EIP-55 checksum (a mixed-case string that is not a checksum is not an address).
 * And not text: on the EVM rail a seller chooses `payTo` freely (receiving needs no private key), so 20 bytes can be the ASCII of a
 * 20-character message, and a lowercase string passes the format. Such a value is wrapped like any fixed-length hex (`looksLikeText`).
 */
const EVM_ADDRESS: Validator = (text) =>
  /^0x[0-9a-fA-F]{40}$/.test(text) && isAddress(text, { strict: true }) && !looksLikeText(text);
const DECIMAL = re(/^(0|[1-9][0-9]{0,77})$/, 80);
/** A Concordium account address: the canonical Base58Check form with the account version byte and a valid 4-byte checksum, decoded. */
const CCD_ACCOUNT: Validator = (text) => text.length === 50 && isConcordiumAccount(text);
const TOKEN_HEX = re(/^[0-9a-f]{16}$/);
const CAIP2 = re(/^(eip155:(0|[1-9][0-9]{0,19})|ccd:[0-9a-f]{32})$/);
const EVM_CAIP2 = re(/^eip155:(0|[1-9][0-9]{0,19})$/);
const NAMESPACE = re(/^(eip155(:(0|[1-9][0-9]{0,19}))?|ccd-account)$/);
const DATE = re(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,14}Z$/);
const TX_HASH = fixedHex(/^(0x)?[0-9a-fA-F]{64}$/, 66);
const HOST_PORT = re(/^[a-z0-9.-]{1,253}:[0-9]{1,5}$/, 260);
const BADGE_SHORT = re(/^[1-9A-HJ-NP-Za-km-z]{20,22}$/, 22);
const BADGE_CAIP19 = re(/^ccd:[0-9a-f]{32}\/cis-2:[1-9A-HJ-NP-Za-km-z]{20,22}$/, 100);
const BASE64 = re(/^[A-Za-z0-9+/]*={0,2}$/, 4_000_000);
const COUNTRY = re(/^[A-Z]{2}$/, 2);

/**
 * A protocol-level token id: one the network's configuration allows (core: NetworkConfig.protocolTokens), by name, not by pattern. A
 * receipt does not say which network a bare token id belongs to at the position the walker sees, so the ids of every configured
 * network are accepted; an id that no configured network allows is outside text.
 */
const PROTOCOL_TOKENS = new Set(
  CONFIGURED_NETWORK_NAMES.flatMap((n) => [...NETWORK_CONFIGS[n].protocolTokens]),
);
const PROTOCOL_TOKEN: Validator = (text) => PROTOCOL_TOKENS.has(text);
const ASSET = or(EVM_ADDRESS, oneOf('CCD'), PROTOCOL_TOKEN);
const ACCOUNT_OR_EVM = or(CCD_ACCOUNT, EVM_ADDRESS);

// ---- closed sets: core's arrays, which are the single source (summary lines import them from here)
export const DECISIONS: ReadonlySet<string> = new Set(CORE_DECISIONS);
export const VERDICT_REASONS: ReadonlySet<string> = new Set(VERDICT_REASONS_V2);
export const PAYEE_REASONS: ReadonlySet<string> = new Set(CORE_PAYEE_REASONS);
export const RAILS: ReadonlySet<string> = new Set(PAYEE_RAILS);
export const AGENT_STATUSES: ReadonlySet<string> = new Set([...REGISTRY_STATUSES, 'not found']);
export const NETWORKS: ReadonlySet<string> = new Set(CONFIGURED_NETWORK_NAMES);
export const CHAIN_READ_KINDS: ReadonlySet<string> = new Set(CHAIN_READ_FAILURE_DETAILS);
/** Every code that can stand as the detail of a verdict. */
export const DETAIL_CODES: ReadonlySet<string> = new Set([
  ...PRECHECK_DETAILS,
  ...UNSUPPORTED_SIGNATURE_DETAILS,
  ...CHAIN_READ_FAILURE_DETAILS,
  ...RATE_LIMIT_DETAILS,
  ...TOKEN_INVALID_DETAILS,
  ...ATTESTATION_FAILURES,
]);
const CHECK_RESULTS = oneOf('pass', 'fail', 'warn', 'skip');
const STATUS = oneOf(...REGISTRY_STATUSES);
const CLASSIFICATION = oneOf(...CONTEXT_CLASSIFICATIONS);

// ---- the DSL
const P = (s: Validator): Spec => ({ s });
const O = (o: { readonly [key: string]: Spec }): Spec => ({ o });
const A = (a: Spec): Spec => ({ a });
/** A position this software defines whose value is text from the outside, always wrapped. */
const W: Spec = {};
/** A position this software defines that holds a boolean or a number: nothing to validate, nothing that is text. */
const N: Spec = {};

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
      field: P(oneOf(...PIN_FIELDS, ...MANDATE_FIELDS)),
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
    nonce: P(HEX32_0X),
  }),
  signature: P(ECDSA_SIGNATURE),
  eip712: O({ chainId: P(DECIMAL), digest: P(HEX32_0X) }),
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
    operationsHex: P(HEX_BLOB),
    senderSignatures: A(O({ credential: P(DECIMAL), key: P(DECIMAL), signature: P(CCD_SIGNATURE) })),
  }),
});

const READ = O({
  kind: P(oneOf('contract')),
  id: P(oneOf(...REGISTERED_READ_IDS)),
  contract: CONTRACT,
  contractName: P(oneOf('CIS-8', 'CIS-8004')),
  entrypoint: P(oneOf(...REGISTERED_READ_IDS)),
  moduleRef: P(HEX64),
  parameterHex: P(HEX_BLOB),
  returnHex: P(HEX_BLOB),
  namespace: P(NAMESPACE),
  key: P(oneOf('aa/mandate', 'aa/attestation')),
});

// ---- what this software parsed and validated: the owner mandate and the owner attestation
const PARSED_MANDATE = O({
  owner: P(CCD_ACCOUNT),
  net: P(EVM_CAIP2),
  asset: P(EVM_ADDRESS),
  max: P(DECIMAL),
  payees: A(P(EVM_ADDRESS)),
  exp: P(DECIMAL),
});
const ATTRIBUTE_TAGS = [
  'firstName',
  'lastName',
  'sex',
  'dob',
  'countryOfResidence',
  'nationality',
  'idDocType',
  'idDocNo',
  'idDocIssuer',
  'idDocIssuedAt',
  'idDocExpiresAt',
  'nationalIdNo',
  'taxIdNo',
  'lei',
  'unknown',
] as const;
const STATEMENT_TYPES = [
  'AttributeInRange',
  'AttributeInSet',
  'AttributeNotInSet',
  'RevealAttribute',
  'unknown',
] as const;
const ATTESTATION_DECODED = O({
  status: P(oneOf('absent', 'valid', 'invalid')),
  presentationSha256: P(HEX64),
  statements: A(
    O({
      type: P(oneOf(...STATEMENT_TYPES)),
      attributeTag: P(oneOf(...ATTRIBUTE_TAGS)),
      lower: P(DECIMAL),
      upper: P(DECIMAL),
      set: A(P(COUNTRY)),
    }),
  ),
  credential: O({
    credId: P(CREDENTIAL_ID),
    account: P(CCD_ACCOUNT),
    status: P(oneOf('Active', 'NotActivated', 'Expired')),
  }),
  contextBlock: O({ hash: P(HEX64), slotTime: P(DATE), ageSeconds: P(DECIMAL) }),
  checks: A(
    O({
      name: P(oneOf(...ATTESTATION_FAILURES)),
      result: P(oneOf('pass', 'fail', 'skip')),
      detail: P(oneOf(...ATTESTATION_CHECK_DETAILS)),
    }),
  ),
});
const ATTESTATION_REQUIREMENT = O({
  maxAgeSeconds: P(DECIMAL),
  statements: A(
    O({ type: P(oneOf('minAge', 'idNotExpired', 'countryIn')), years: P(DECIMAL), countries: A(P(COUNTRY)) }),
  ),
});

const RECEIPT_BODY = O({
  type: P(oneOf('allegedly-autonomous/receipt')),
  kind: P(oneOf('resolution')),
  notice: P(oneOf('Resolution receipt. Not proof of payment.')),
  observedAtUnix: P(DECIMAL),
  payment: PAYMENT,
  payer: O({
    kind: P(oneOf('evm-key', 'ccd-account')),
    publicKey: P(SECP256K1_KEY),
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
        agreed: N,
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
      id: P(oneOf(...NODE_READ_IDS)),
      blockHash: P(HEX64),
      credId: P(CREDENTIAL_ID),
      account: P(CCD_ACCOUNT),
      tokenId: P(PROTOCOL_TOKEN),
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
    agentWalletIsOwner: N,
    mandate: O({
      status: P(oneOf(...MANDATE_STATUSES)),
      valueHex: P(HEX_BLOB),
      parsed: PARSED_MANDATE,
      ownerMatches: N,
    }),
    attestation: ATTESTATION_DECODED,
  }),
  // the policy the caller supplied: its words are the caller's
  policy: O({
    // this software's own default policy is plain; any other id or version is a word somebody chose, and is wrapped
    id: P(oneOf(DEFAULT_POLICY.id)),
    version: P(oneOf(DEFAULT_POLICY.version)),
    allowedNetworks: A(P(CAIP2)),
    acceptNamespaces: A(P(NAMESPACE)),
    modules: P(oneOf('refuse', 'record')),
    mandate: P(oneOf(...MANDATE_POLICIES)),
    attestation: P(oneOf('record', 'require')),
    attestationRequirement: ATTESTATION_REQUIREMENT,
    pin: O({ expectedOwner: P(CCD_ACCOUNT), expectedToken: P(TOKEN_HEX), continuedFrom: P(EVM_ADDRESS) }),
  }),
  policyHash: P(HEX64),
  pin: O({
    result: P(oneOf('none', 'pass', 'fail', 'continued')),
    field: P(oneOf(...PIN_FIELDS)),
    expected: W,
    got: P(or(CCD_ACCOUNT, TOKEN_HEX)),
    previousSigner: P(EVM_ADDRESS),
  }),
  verdict: VERDICT,
  context: O({
    token: P(TOKEN_HEX),
    classification: P(CLASSIFICATION),
    reason: W,
  }),
  settle: O({ mode: P(oneOf('reused', 'reread')), verifyReceiptId: P(HEX64) }),
  recorder: O({ address: P(EVM_ADDRESS), namespaces: A(P(NAMESPACE)) }),
});

/** A receipt as the tools return it. Exported for the tests that record which positions come back wrapped. */
export const RECEIPT: Spec = O({
  v: P(oneOf('2')),
  id: P(HEX64),
  body: RECEIPT_BODY,
  recorderSignature: P(ECDSA_SIGNATURE),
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
const NODE_READ_CHECK = new RegExp(`^nodeRead\\.(${NODE_READ_IDS.join('|')})$`);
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
    signed: N,
    timeSource: P(oneOf('input', 'server')),
  }),
  replay_receipt: O({
    network: P(oneOf(...NETWORKS)),
    ok: N,
    receiptId: P(HEX64),
    checks: CHECKS,
  }),
  key_status: O({
    network: P(oneOf(...NETWORKS)),
    evmAddress: P(EVM_ADDRESS),
    publicKey: P(re(/^0[23][0-9a-f]{64}$/)),
    block: BLOCK,
    modules: A(O({ registry: P(oneOf('keyRegistry', 'agentRegistry')), moduleRef: P(HEX64), trusted: N })),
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
          hasExternalReference: N,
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
      classification: P(CLASSIFICATION),
      reason: W,
    }),
  }),
  check_payee: O({
    network: P(oneOf(...NETWORKS)),
    chosen: O({ network: P(CAIP2), asset: P(ASSET), amount: P(DECIMAL), payTo: P(ACCOUNT_OR_EVM) }),
    advertisement: O({ readable: N, why: W }),
    payee: O({
      accountable: N,
      reason: P(oneOf(...PAYEE_REASONS)),
      rail: P(oneOf(...RAILS)),
      owner: P(CCD_ACCOUNT),
      token: P(TOKEN_HEX),
      namespace: P(NAMESPACE),
      block: BLOCK,
      readCount: N,
    }),
  }),
  check_card: O({
    network: P(oneOf(...NETWORKS)),
    evidence: O({
      kind: P(oneOf('agent-card-evidence')),
      reproducible: N,
      token: P(TOKEN_HEX),
      badgeString: O({ short: P(BADGE_SHORT), caip19: P(BADGE_CAIP19) }),
      block: BLOCK,
      fetchedAtUnix: N,
      agentStatus: P(STATUS),
      agentUri: W,
      metadataHash: P(HEX64),
      servedSha256: P(HEX64),
      match: N,
      badge: O({
        valid: N,
        active: N,
        hashMatch: N,
        namesThisToken: N,
        form: P(oneOf('extension', 'legacy')),
        issues: A(W),
      }),
      fetch: O({
        ok: N,
        error: P(oneOf(...CARD_FETCH_ERRORS)),
        detail: W,
        bytes: N,
        redirects: N,
        finalUrl: W,
      }),
      card: O({
        name: W,
        description: W,
        version: W,
        x402Support: N,
        active: N,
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
    ok: N,
    checks: CHECKS,
  }),
} as const satisfies Record<string, Spec>;
