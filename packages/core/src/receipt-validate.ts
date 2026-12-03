import { ATTESTATION_FAILURES } from './attestation.js';
import { CCD_ACCOUNT_NAMESPACE, isNamespace } from './namespaces.js';
import { parsePolicyV2 } from './policy.js';
import { validateReceiptV1 } from './receipt-validate-v1.js';
import { TOKEN_INVALID_DETAILS } from './types-v2.js';

// Validation of receipts read from untrusted JSON. validateReceipt dispatches on the receipt's `v`: version 1 is the
// frozen validator in receipt-validate-v1.ts, version 2 is validateReceiptV2 below, which mirrors
// spec/receipt-v2.schema.json by hand (a schema compiler would mean generating code at run time).
// Neither throws: each returns a list of problems, and an empty list means the structure is sound.

const HEX64 = /^[0-9a-f]{64}$/;
const HEX_BYTES = /^([0-9a-f]{2})*$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** An EVM address in the lowercase form a receipt holds for a signer or a mandate address. */
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/;
const COMPRESSED_KEY = /^0[23][0-9a-f]{64}$/;
const UINT = /^(0|[1-9][0-9]{0,77})$/;
const UNIX = /^(0|[1-9][0-9]{0,14})$/;
const CCD_ACCOUNT = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
const TOKEN_ID = /^[0-9a-f]{16}$/;
const HEX32_PREFIXED = /^0x[0-9a-fA-F]{64}$/;
const SIGNATURE_65 = /^0x[0-9a-fA-F]{130}$/;
const NETWORK = /^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,64}$/;
const READ_ID = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

const MAX_TEXT = 1024;
const MAX_URI = 4096;
const MAX_SIGNATURE_TEXT = 16_384;
const MAX_HEX_CHARS = 131_072;
const MAX_READS = 32;
const MAX_NODE_READS = 5;
const MAX_ATTACHMENT_CHARS = 65_536;
const META_KEY = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
const CRED_ID = /^[0-9a-f]{96}$/;
const ATTESTATION_CHECK_NAMES = [
  'hash',
  'proof',
  'status',
  'owner',
  'nonce',
  'context',
  'freshness',
  'statement:minAge',
  'statement:idNotExpired',
  'statement:countryIn',
];

const CONTRACT_NAMES = ['CIS-8', 'CIS-8004'];
const STATUSES = ['Active', 'Revoked'];
const PAYLOAD_FORMS = ['eip3009', 'permit2', 'malformed'];
const CLASSIFICATIONS = ['revoked', 'transferred', 'unlinked', 'unknown'];
const PRECHECK_DETAILS = [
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
];
const UNSUPPORTED_DETAILS = ['permit2', 'erc6492', 'non_ecdsa_length'];
const CHAIN_FAILURE_DETAILS = [
  'rate_limited',
  'network',
  'block_unavailable',
  'schema_unavailable',
  'invoke_failed',
  'unexpected_shape',
];
const RATE_LIMIT_DETAILS = ['client', 'payer', 'capacity'];
const REGISTRY_ROLES = ['keyRegistry', 'agentRegistry'];
const ENDPOINT = /^[A-Za-z0-9.-]{1,253}:[0-9]{1,5}$/;
const REASONS_WITHOUT_DETAIL = [
  'accountable',
  'signature_mismatch',
  'key_not_bound',
  'key_revoked',
  'key_bound_no_active_agent',
  'owner_mismatch',
  'mandate_required',
  'attestation_required',
  'token_claim_missing',
  'wallet_mismatch',
];

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates a receipt of any supported version. An unsupported `v` is reported as a problem. */
export function validateReceipt(value: unknown): string[] {
  if (isRec(value) && value['v'] === '2') return validateReceiptV2(value);
  return validateReceiptV1(value);
}

export function validateReceiptV2(value: unknown): string[] {
  const problems: string[] = [];
  // a receipt of a native Concordium payment, by what its payment says it is
  const isNativeReceipt =
    isRec(value) &&
    isRec(value['body']) &&
    isRec(value['body']['payment']) &&
    value['body']['payment']['payloadKind'] === 'ccd-exact-sponsored-v1';
  const bad = (path: string, why: string): void => void problems.push(`${path} ${why}`);

  const obj = (
    v: unknown,
    path: string,
    keys: readonly string[],
    required: readonly string[],
  ): Rec | null => {
    if (!isRec(v)) {
      bad(path, 'must be an object');
      return null;
    }
    for (const k of Object.keys(v))
      if (!keys.includes(k)) bad(path, `has an unknown property ${k.slice(0, 40)}`);
    for (const k of required) if (!(k in v)) bad(path, `is missing ${k}`);
    return v;
  };
  const text = (v: unknown, path: string, pattern?: RegExp, max = MAX_TEXT): v is string => {
    if (typeof v !== 'string' || v.length > max || (pattern !== undefined && !pattern.test(v))) {
      bad(path, 'is malformed');
      return false;
    }
    return true;
  };
  const oneOf = (v: unknown, path: string, allowed: readonly string[]): v is string => {
    if (typeof v !== 'string' || !allowed.includes(v)) {
      bad(path, 'has an unsupported value');
      return false;
    }
    return true;
  };
  const nullable = (v: unknown, check: (v: unknown) => void): void => {
    if (v !== null) check(v);
  };
  const namespace = (v: unknown, path: string): v is string => {
    // a native payment's one "namespace" is the account itself; any other receipt holds EVM namespaces only
    const nativeNamespace = v === CCD_ACCOUNT_NAMESPACE && isNativeReceipt;
    if (typeof v !== 'string' || (!isNamespace(v) && !nativeNamespace)) {
      bad(path, 'is not a namespace (eip155 or eip155:<chainId>)');
      return false;
    }
    return true;
  };
  const contract = (v: unknown, path: string): void => {
    const o = obj(v, path, ['index', 'subindex'], ['index', 'subindex']);
    if (o) {
      text(o['index'], `${path}.index`, UINT);
      text(o['subindex'], `${path}.subindex`, UINT);
    }
  };

  const doc = obj(
    value,
    'receipt',
    ['v', 'id', 'body', 'recorderSignature', 'settlement', 'attachments'],
    ['v', 'id', 'body'],
  );
  if (!doc) return problems;
  if (doc['v'] !== '2') bad('receipt.v', 'must be "2"');
  if ('attachments' in doc) {
    const a = obj(doc['attachments'], 'receipt.attachments', ['attestationPresentation'], []);
    if (a && 'attestationPresentation' in a) {
      const p = a['attestationPresentation'];
      let size = Number.POSITIVE_INFINITY;
      try {
        size = JSON.stringify(p)?.length ?? Number.POSITIVE_INFINITY;
      } catch {
        // not JSON: left infinite
      }
      if (!isRec(p) || size > MAX_ATTACHMENT_CHARS)
        bad(
          'receipt.attachments.attestationPresentation',
          'must be a JSON object of at most 65536 characters',
        );
    }
  }
  text(doc['id'], 'receipt.id', HEX64);
  if ('recorderSignature' in doc) text(doc['recorderSignature'], 'receipt.recorderSignature', SIGNATURE_65);
  if ('settlement' in doc) {
    const s = obj(
      doc['settlement'],
      'receipt.settlement',
      ['network', 'transactionHash'],
      ['network', 'transactionHash'],
    );
    if (s) {
      text(s['network'], 'receipt.settlement.network', NETWORK);
      // an EVM transaction hash is 0x-prefixed; a Concordium one is 64 lowercase hex characters, with no prefix
      const native = typeof s['network'] === 'string' && s['network'].startsWith('ccd:');
      text(s['transactionHash'], 'receipt.settlement.transactionHash', native ? HEX64 : HEX32_PREFIXED);
    }
  }

  const allBodyKeys = [
    'type',
    'kind',
    'notice',
    'observedAtUnix',
    'payment',
    'payer',
    'chain',
    'binding',
    'reads',
    'decoded',
    'policy',
    'policyHash',
    'pin',
    'verdict',
  ];
  const body = obj(
    doc['body'],
    'body',
    [...allBodyKeys, 'context', 'settle', 'recorder', 'nodeReads'],
    allBodyKeys,
  );
  if (!body) return problems;
  if (body['type'] !== 'allegedly-autonomous/receipt') bad('body.type', 'is wrong');
  if (body['kind'] !== 'resolution') bad('body.kind', 'is wrong');
  if (body['notice'] !== 'Resolution receipt. Not proof of payment.') bad('body.notice', 'is wrong');
  text(body['observedAtUnix'], 'body.observedAtUnix', UNIX);

  // payment: the EVM exact rail, or the native Concordium sponsored rail, told apart by payloadKind
  const nativePayment = isNativeReceipt;
  const paymentKeys = nativePayment
    ? ['requirements', 'payloadKind', 'payloadForm', 'accepted', 'tokenClaim', 'transaction']
    : ['requirements', 'payloadKind', 'payloadForm', 'accepted', 'authorization', 'signature', 'eip712'];
  const payment = obj(body['payment'], 'body.payment', paymentKeys, paymentKeys);
  if (payment && nativePayment) {
    const req = obj(
      payment['requirements'],
      'body.payment.requirements',
      ['scheme', 'network', 'asset', 'amount', 'payTo', 'feePayer', 'maxTimeoutSeconds'],
      ['scheme', 'network', 'asset', 'amount', 'payTo', 'feePayer', 'maxTimeoutSeconds'],
    );
    if (req) {
      for (const k of ['scheme', 'network', 'asset', 'amount', 'payTo'])
        text(req[k], `body.payment.requirements.${k}`);
      nullable(req['feePayer'], (v) => void text(v, 'body.payment.requirements.feePayer', CCD_ACCOUNT));
      nullable(
        req['maxTimeoutSeconds'],
        (v) => void text(v, 'body.payment.requirements.maxTimeoutSeconds', UINT, 10),
      );
    }
    oneOf(payment['payloadKind'], 'body.payment.payloadKind', ['ccd-exact-sponsored-v1']);
    oneOf(payment['payloadForm'], 'body.payment.payloadForm', ['ccd-exact-sponsored-v1', 'malformed']);
    nullable(payment['accepted'], (a) => {
      const o = obj(
        a,
        'body.payment.accepted',
        ['network', 'asset', 'payTo', 'amount'],
        ['network', 'asset', 'payTo', 'amount'],
      );
      if (o)
        for (const k of ['network', 'asset', 'payTo', 'amount'])
          nullable(o[k], (v) => void text(v, `body.payment.accepted.${k}`));
    });
    nullable(payment['tokenClaim'], (v) => void text(v, 'body.payment.tokenClaim', TOKEN_ID));
    if ((payment['payloadForm'] === 'malformed') !== (payment['transaction'] === null))
      bad('body.payment.transaction', 'is null exactly when the payload is malformed');
    nullable(payment['transaction'], (t) => {
      const keys = [
        'version',
        'sender',
        'nonce',
        'expiry',
        'energy',
        'numSignatures',
        'sponsor',
        'sponsorNumSignatures',
        'kind',
        'asset',
        'toAddress',
        'amount',
        'decimals',
        'operationsHex',
        'senderSignatures',
      ];
      const o = obj(t, 'body.payment.transaction', keys, keys);
      if (!o) return;
      if (o['version'] !== '1') bad('body.payment.transaction.version', 'must be "1"');
      for (const k of ['sender', 'sponsor', 'toAddress'])
        text(o[k], `body.payment.transaction.${k}`, CCD_ACCOUNT);
      for (const k of ['nonce', 'expiry', 'energy', 'numSignatures', 'sponsorNumSignatures', 'amount'])
        text(o[k], `body.payment.transaction.${k}`, UINT, 20);
      oneOf(o['kind'], 'body.payment.transaction.kind', ['ccd', 'plt']);
      text(o['asset'], 'body.payment.transaction.asset', /^[A-Za-z0-9._-]{1,128}$/, 128);
      if ((o['kind'] === 'plt') !== (o['decimals'] !== null))
        bad('body.payment.transaction.decimals', 'is present exactly for a token transfer');
      if ((o['kind'] === 'plt') !== (o['operationsHex'] !== null))
        bad('body.payment.transaction.operationsHex', 'is present exactly for a token transfer');
      nullable(o['decimals'], (v) => void text(v, 'body.payment.transaction.decimals', /^[0-9]{1,2}$/, 2));
      nullable(
        o['operationsHex'],
        (v) => void text(v, 'body.payment.transaction.operationsHex', /^([0-9a-f]{2}){1,1024}$/, 2048),
      );
      const sigs = o['senderSignatures'];
      if (!Array.isArray(sigs) || sigs.length < 1 || sigs.length > 16)
        bad('body.payment.transaction.senderSignatures', 'must be an array of 1 to 16 signatures');
      else
        sigs.forEach((s: unknown, i: number) => {
          const path = `body.payment.transaction.senderSignatures[${i}]`;
          const so = obj(s, path, ['credential', 'key', 'signature'], ['credential', 'key', 'signature']);
          if (!so) return;
          text(so['credential'], `${path}.credential`, /^[0-9]{1,3}$/, 3);
          text(so['key'], `${path}.key`, /^[0-9]{1,3}$/, 3);
          text(so['signature'], `${path}.signature`, /^[0-9a-f]{128}$/, 128);
        });
    });
  } else if (payment) {
    const req = obj(
      payment['requirements'],
      'body.payment.requirements',
      ['scheme', 'network', 'asset', 'amount', 'payTo', 'assetTransferMethod', 'domain'],
      ['scheme', 'network', 'asset', 'amount', 'payTo', 'assetTransferMethod', 'domain'],
    );
    if (req) {
      for (const k of ['scheme', 'network', 'asset', 'amount', 'payTo', 'assetTransferMethod']) {
        text(req[k], `body.payment.requirements.${k}`);
      }
      nullable(req['domain'], (d) => {
        const o = obj(d, 'body.payment.requirements.domain', ['name', 'version'], ['name', 'version']);
        if (o) {
          text(o['name'], 'body.payment.requirements.domain.name');
          text(o['version'], 'body.payment.requirements.domain.version');
        }
      });
    }
    oneOf(payment['payloadKind'], 'body.payment.payloadKind', ['evm-exact-eip3009']);
    oneOf(payment['payloadForm'], 'body.payment.payloadForm', PAYLOAD_FORMS);
    nullable(payment['accepted'], (a) => {
      const o = obj(
        a,
        'body.payment.accepted',
        ['network', 'asset', 'payTo', 'amount'],
        ['network', 'asset', 'payTo', 'amount'],
      );
      if (o)
        for (const k of ['network', 'asset', 'payTo', 'amount'])
          nullable(o[k], (v) => void text(v, `body.payment.accepted.${k}`));
    });
    nullable(payment['authorization'], (a) => {
      const keys = ['from', 'to', 'value', 'validAfter', 'validBefore', 'nonce'];
      const o = obj(a, 'body.payment.authorization', keys, keys);
      if (o) for (const k of keys) text(o[k], `body.payment.authorization.${k}`);
    });
    nullable(
      payment['signature'],
      (s) => void text(s, 'body.payment.signature', undefined, MAX_SIGNATURE_TEXT),
    );
    nullable(payment['eip712'], (e) => {
      const o = obj(e, 'body.payment.eip712', ['chainId', 'digest'], ['chainId', 'digest']);
      if (o) {
        text(o['chainId'], 'body.payment.eip712.chainId', UINT);
        text(o['digest'], 'body.payment.eip712.digest', HEX32_PREFIXED);
      }
    });
  }

  nullable(body['payer'], (p) => {
    if (isRec(p) && p['kind'] === 'ccd-account') {
      // a native payer is identified by its account signature, which was verified against the account's keys
      const o = obj(p, 'body.payer', ['kind', 'address', 'signature'], ['kind', 'address', 'signature']);
      if (o) {
        text(o['address'], 'body.payer.address', CCD_ACCOUNT);
        if (o['signature'] !== 'verified') bad('body.payer.signature', 'must be "verified"');
      }
      if (!nativePayment)
        bad('body.payer.kind', 'is a Concordium account but the payment is not a native one');
      return;
    }
    if (nativePayment) bad('body.payer.kind', 'must be a Concordium account for a native payment');
    const o = obj(p, 'body.payer', ['kind', 'publicKey', 'address'], ['kind', 'publicKey', 'address']);
    if (o) {
      oneOf(o['kind'], 'body.payer.kind', ['evm-key']);
      text(o['publicKey'], 'body.payer.publicKey', COMPRESSED_KEY);
      text(o['address'], 'body.payer.address', ADDRESS);
    }
  });

  nullable(body['chain'], (c) => {
    const o = obj(
      c,
      'body.chain',
      ['network', 'genesisHash', 'block', 'keyRegistry', 'agentRegistry', 'nodes', 'untrustedModules'],
      ['network', 'genesisHash', 'block', 'keyRegistry', 'agentRegistry'],
    );
    if (!o) return;
    if ('nodes' in o) {
      const nodes = o['nodes'];
      if (!Array.isArray(nodes) || nodes.length > 8)
        bad('body.chain.nodes', 'must be an array of at most 8 nodes');
      else
        nodes.forEach((n: unknown, i: number) => {
          const path = `body.chain.nodes[${i}]`;
          const no = obj(
            n,
            path,
            ['endpoint', 'transport', 'role', 'agreed'],
            ['endpoint', 'transport', 'role'],
          );
          if (!no) return;
          text(no['endpoint'], `${path}.endpoint`, ENDPOINT);
          oneOf(no['transport'], `${path}.transport`, ['tls', 'plaintext']);
          oneOf(no['role'], `${path}.role`, ['primary', 'failover', 'crosscheck']);
          if ('agreed' in no) {
            if (typeof no['agreed'] !== 'boolean') bad(`${path}.agreed`, 'must be a boolean');
            if (no['role'] !== 'crosscheck') bad(`${path}.agreed`, 'is only allowed for the crosscheck role');
          } else if (no['role'] === 'crosscheck') bad(path, 'is missing agreed');
        });
    }
    if ('untrustedModules' in o) {
      const list = o['untrustedModules'];
      if (!Array.isArray(list) || list.length < 1 || list.length > 2)
        bad('body.chain.untrustedModules', 'must be an array of 1 or 2 modules');
      else
        list.forEach((m: unknown, i: number) => {
          const path = `body.chain.untrustedModules[${i}]`;
          const mo = obj(m, path, ['registry', 'moduleRef'], ['registry', 'moduleRef']);
          if (!mo) return;
          oneOf(mo['registry'], `${path}.registry`, REGISTRY_ROLES);
          text(mo['moduleRef'], `${path}.moduleRef`, HEX64);
        });
    }
    text(o['network'], 'body.chain.network', NETWORK);
    text(o['genesisHash'], 'body.chain.genesisHash', HEX64);
    const block = obj(
      o['block'],
      'body.chain.block',
      ['hash', 'height', 'slotTime'],
      ['hash', 'height', 'slotTime'],
    );
    if (block) {
      text(block['hash'], 'body.chain.block.hash', HEX64);
      text(block['height'], 'body.chain.block.height', UINT);
      text(block['slotTime'], 'body.chain.block.slotTime', undefined, 64);
    }
    contract(o['keyRegistry'], 'body.chain.keyRegistry');
    contract(o['agentRegistry'], 'body.chain.agentRegistry');
  });

  // binding
  let accepted: string[] | null = null;
  let matched: string | null | undefined;
  const binding = obj(
    body['binding'],
    'body.binding',
    ['keyType', 'accepted', 'matched'],
    ['keyType', 'accepted', 'matched'],
  );
  if (binding) {
    if (binding['keyType'] !== (nativePayment ? 'ccd-account' : 'secp256k1-compressed'))
      bad('body.binding.keyType', 'is wrong');
    const list = binding['accepted'];
    if (!Array.isArray(list) || list.length < 1 || list.length > 6) {
      bad('body.binding.accepted', 'must be an array of 1 to 6 namespaces');
    } else {
      let ok = true;
      list.forEach((n: unknown, i: number) => {
        if (!namespace(n, `body.binding.accepted[${i}]`)) ok = false;
      });
      if (new Set(list).size !== list.length) {
        bad('body.binding.accepted', 'repeats a namespace');
        ok = false;
      }
      if (ok) accepted = list as string[];
    }
    matched =
      binding['matched'] === null
        ? null
        : namespace(binding['matched'], 'body.binding.matched')
          ? (binding['matched'] as string)
          : undefined;
    if (accepted !== null && typeof matched === 'string' && !accepted.includes(matched))
      bad('body.binding.matched', 'is not one of the accepted namespaces');
  }

  // reads: a union on kind, only "contract" exists. An unknown id is allowed here and skipped by a replay.
  if (!Array.isArray(body['reads']) || body['reads'].length > MAX_READS) {
    bad('body.reads', `must be an array of at most ${MAX_READS} reads`);
  } else {
    body['reads'].forEach((r: unknown, i: number) => {
      const path = `body.reads[${i}]`;
      const keys = [
        'kind',
        'id',
        'contract',
        'contractName',
        'entrypoint',
        'moduleRef',
        'parameterHex',
        'returnHex',
        'namespace',
        'key',
      ];
      const o = obj(
        r,
        path,
        keys,
        keys.filter((k) => k !== 'namespace' && k !== 'key'),
      );
      if (!o) return;
      if ('key' in o) {
        text(o['key'], `${path}.key`, META_KEY, 64);
        if (o['id'] !== 'getMetadata') bad(`${path}.key`, 'is only for a getMetadata read');
      }
      oneOf(o['kind'], `${path}.kind`, ['contract']);
      text(o['id'], `${path}.id`, READ_ID, 64);
      contract(o['contract'], `${path}.contract`);
      oneOf(o['contractName'], `${path}.contractName`, CONTRACT_NAMES);
      text(o['entrypoint'], `${path}.entrypoint`, undefined, 128);
      text(o['moduleRef'], `${path}.moduleRef`, HEX64);
      text(o['parameterHex'], `${path}.parameterHex`, HEX_BYTES, MAX_HEX_CHARS);
      text(o['returnHex'], `${path}.returnHex`, HEX_BYTES, MAX_HEX_CHARS);
      if ('namespace' in o) namespace(o['namespace'], `${path}.namespace`);
    });
  }

  // the node reads of an attestation check
  if ('nodeReads' in body) {
    const list = body['nodeReads'];
    if (!Array.isArray(list) || list.length < 1 || list.length > MAX_NODE_READS) {
      bad('body.nodeReads', `must be an array of 1 to ${MAX_NODE_READS} reads`);
    } else {
      list.forEach((r: unknown, i: number) => {
        const path = `body.nodeReads[${i}]`;
        const o = obj(
          r,
          path,
          ['id', 'blockHash', 'credId', 'account', 'tokenId', 'responseSha256'],
          ['id', 'blockHash', 'responseSha256'],
        );
        if (!o) return;
        oneOf(o['id'], `${path}.id`, [
          'accountByCredId',
          'cryptographicParameters',
          'blockInfo',
          'accountKeys',
          'tokenInfo',
        ]);
        text(o['blockHash'], `${path}.blockHash`, HEX64);
        text(o['responseSha256'], `${path}.responseSha256`, HEX64);
        if ((o['id'] === 'accountByCredId') !== 'credId' in o)
          bad(`${path}.credId`, 'is present exactly for an accountByCredId read');
        if ('credId' in o) text(o['credId'], `${path}.credId`, CRED_ID);
        if ((o['id'] === 'accountKeys') !== 'account' in o)
          bad(`${path}.account`, 'is present exactly for an accountKeys read');
        if ('account' in o) text(o['account'], `${path}.account`, CCD_ACCOUNT);
        if (o['id'] === 'accountKeys' && !nativePayment)
          bad(`${path}.id`, 'an accountKeys read belongs to a native payment');
        if ((o['id'] === 'tokenInfo') !== 'tokenId' in o)
          bad(`${path}.tokenId`, 'is present exactly for a tokenInfo read');
        if ('tokenId' in o) text(o['tokenId'], `${path}.tokenId`, /^[A-Za-z0-9._-]{1,128}$/, 128);
        if (o['id'] === 'tokenInfo' && !nativePayment)
          bad(`${path}.id`, 'a tokenInfo read belongs to a native payment');
      });
    }
  }

  // decoded
  nullable(body['decoded'], (d) => {
    const required = ['matches', 'selected', 'agentUri', 'metadataHash', 'agentWallet', 'agentWalletIsOwner'];
    const keys = [...required, 'mandate', 'attestation'];
    const o = obj(d, 'body.decoded', keys, required);
    if (!o) return;
    if ('attestation' in o) {
      const a = obj(
        o['attestation'],
        'body.decoded.attestation',
        ['status', 'presentationSha256', 'statements', 'credential', 'contextBlock', 'checks'],
        ['status', 'presentationSha256', 'statements', 'credential', 'contextBlock', 'checks'],
      );
      if (a) {
        oneOf(a['status'], 'body.decoded.attestation.status', ['absent', 'valid', 'invalid']);
        nullable(
          a['presentationSha256'],
          (v) => void text(v, 'body.decoded.attestation.presentationSha256', HEX64),
        );
        const statements = a['statements'];
        if (!Array.isArray(statements) || statements.length > 8)
          bad('body.decoded.attestation.statements', 'must be an array of at most 8 statements');
        else
          statements.forEach((s: unknown, i: number) => {
            const path = `body.decoded.attestation.statements[${i}]`;
            if (!isRec(s) || typeof s['type'] !== 'string' || typeof s['attributeTag'] !== 'string') {
              bad(path, 'must be an object with a type and an attributeTag');
              return;
            }
            text(s['type'], `${path}.type`, /^[A-Za-z]{1,40}$/, 40);
            text(s['attributeTag'], `${path}.attributeTag`, /^[A-Za-z]{1,40}$/, 40);
            const extra =
              s['type'] === 'AttributeInRange'
                ? ['lower', 'upper']
                : s['type'] === 'AttributeInSet'
                  ? ['set']
                  : [];
            for (const k of Object.keys(s))
              if (!['type', 'attributeTag', ...extra].includes(k))
                bad(path, `has an unknown property ${k.slice(0, 40)}`);
            for (const k of extra) if (!(k in s)) bad(path, `is missing ${k}`);
            if ('lower' in s) text(s['lower'], `${path}.lower`, undefined, 64);
            if ('upper' in s) text(s['upper'], `${path}.upper`, undefined, 64);
            if ('set' in s) {
              if (!Array.isArray(s['set']) || s['set'].length > 300)
                bad(`${path}.set`, 'must be an array of at most 300 values');
              else
                s['set'].forEach((v: unknown, j: number) => void text(v, `${path}.set[${j}]`, undefined, 64));
            }
          });
        nullable(a['credential'], (c) => {
          const co = obj(
            c,
            'body.decoded.attestation.credential',
            ['credId', 'account', 'status'],
            ['credId', 'account', 'status'],
          );
          if (!co) return;
          text(co['credId'], 'body.decoded.attestation.credential.credId', CRED_ID);
          nullable(
            co['account'],
            (v) => void text(v, 'body.decoded.attestation.credential.account', CCD_ACCOUNT),
          );
          nullable(
            co['status'],
            (v) =>
              void oneOf(v, 'body.decoded.attestation.credential.status', [
                'Active',
                'NotActivated',
                'Expired',
              ]),
          );
        });
        nullable(a['contextBlock'], (c) => {
          const co = obj(
            c,
            'body.decoded.attestation.contextBlock',
            ['hash', 'slotTime', 'ageSeconds'],
            ['hash', 'slotTime', 'ageSeconds'],
          );
          if (!co) return;
          text(co['hash'], 'body.decoded.attestation.contextBlock.hash', HEX64);
          nullable(
            co['slotTime'],
            (v) =>
              void text(
                v,
                'body.decoded.attestation.contextBlock.slotTime',
                /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,16}Z$/,
                40,
              ),
          );
          nullable(
            co['ageSeconds'],
            (v) => void text(v, 'body.decoded.attestation.contextBlock.ageSeconds', UINT, 10),
          );
        });
        const checks = a['checks'];
        if (!Array.isArray(checks) || checks.length > 16)
          bad('body.decoded.attestation.checks', 'must be an array of at most 16 checks');
        else
          checks.forEach((c: unknown, i: number) => {
            const path = `body.decoded.attestation.checks[${i}]`;
            const co = obj(c, path, ['name', 'result', 'detail'], ['name', 'result']);
            if (!co) return;
            oneOf(co['name'], `${path}.name`, ATTESTATION_CHECK_NAMES);
            oneOf(co['result'], `${path}.result`, ['pass', 'fail', 'skip']);
            if ('detail' in co) text(co['detail'], `${path}.detail`, /^[a-z_]{1,40}$/, 40);
          });
        // what each status means for the checks
        if (Array.isArray(checks)) {
          const results = checks.map((c: unknown) => (isRec(c) ? c['result'] : undefined));
          if (a['status'] === 'absent' && checks.length !== 0)
            bad('body.decoded.attestation.checks', 'must be empty for an absent attestation');
          if (a['status'] === 'valid' && !results.every((r) => r === 'pass'))
            bad('body.decoded.attestation.status', 'is valid but a check did not pass');
          if (a['status'] === 'invalid' && !results.some((r) => r === 'fail'))
            bad('body.decoded.attestation.status', 'is invalid but no check failed');
        }
      }
    }
    if ('mandate' in o) {
      const m = obj(
        o['mandate'],
        'body.decoded.mandate',
        ['status', 'valueHex', 'parsed', 'ownerMatches'],
        ['status', 'valueHex', 'ownerMatches'],
      );
      if (m) {
        const status = m['status'];
        oneOf(status, 'body.decoded.mandate.status', ['absent', 'stale', 'malformed', 'expired', 'valid']);
        nullable(
          m['valueHex'],
          (v) => void text(v, 'body.decoded.mandate.valueHex', /^([0-9a-f]{2}){0,486}$/, 972),
        );
        nullable(m['ownerMatches'], (v) => {
          if (typeof v !== 'boolean') bad('body.decoded.mandate.ownerMatches', 'must be a boolean or null');
        });
        // what each status means for the other fields
        const expectedMatch: Record<string, boolean | null> = {
          absent: null,
          malformed: null,
          stale: false,
          expired: true,
          valid: true,
        };
        if (
          typeof status === 'string' &&
          status in expectedMatch &&
          m['ownerMatches'] !== expectedMatch[status]
        )
          bad('body.decoded.mandate.ownerMatches', `does not fit the status ${status}`);
        if (status === 'absent' && typeof m['valueHex'] === 'string' && m['valueHex'] !== '')
          bad('body.decoded.mandate.valueHex', 'must be null or empty for an absent mandate');
        if (status !== 'absent' && m['valueHex'] === null) bad('body.decoded.mandate.valueHex', 'is missing');
        if ((status === 'valid') !== 'parsed' in m)
          bad('body.decoded.mandate.parsed', 'is present exactly when the status is valid');
        if ('parsed' in m) {
          const pk = ['owner', 'net', 'asset', 'max', 'payees', 'exp'];
          const p = obj(m['parsed'], 'body.decoded.mandate.parsed', pk, ['owner', 'net', 'exp']);
          if (p) {
            text(p['owner'], 'body.decoded.mandate.parsed.owner', CCD_ACCOUNT);
            text(p['net'], 'body.decoded.mandate.parsed.net', /^eip155:(0|[1-9][0-9]{0,19})$/);
            text(p['exp'], 'body.decoded.mandate.parsed.exp', /^[1-9][0-9]{0,11}$/);
            if ('asset' in p) text(p['asset'], 'body.decoded.mandate.parsed.asset', EVM_ADDRESS);
            if ('max' in p) text(p['max'], 'body.decoded.mandate.parsed.max', /^(0|[1-9][0-9]{0,77})$/);
            if ('payees' in p) {
              const list = p['payees'];
              if (!Array.isArray(list) || list.length < 1 || list.length > 16)
                bad('body.decoded.mandate.parsed.payees', 'must be an array of 1 to 16 addresses');
              else
                list.forEach(
                  (a: unknown, i: number) =>
                    void text(a, `body.decoded.mandate.parsed.payees[${i}]`, EVM_ADDRESS),
                );
            }
            if (!('asset' in p) && !('max' in p) && !('payees' in p))
              bad('body.decoded.mandate.parsed', 'must hold at least one of asset, max and payees');
          }
        }
      }
    }
    const matches = o['matches'];
    if (!Array.isArray(matches) || matches.length < 1 || matches.length > 6) {
      bad('body.decoded.matches', 'must be an array of 1 to 6 entries');
    } else {
      const names: unknown[] = [];
      matches.forEach((m: unknown, i: number) => {
        const path = `body.decoded.matches[${i}]`;
        const mk = ['namespace', 'keyOwner', 'keyStatus', 'agentOwner', 'agentStatus', 'tokenId'];
        const mo = obj(m, path, [...mk, 'via'], mk);
        if (!mo) return;
        namespace(mo['namespace'], `${path}.namespace`);
        names.push(mo['namespace']);
        // a native match is an agent-wallet binding with NO key fields (no key was read); an EVM match is a key lookup
        if (nativePayment) {
          if (mo['via'] !== 'agent-wallet') bad(`${path}.via`, 'must be "agent-wallet" for a native payment');
          if (mo['keyOwner'] !== null || mo['keyStatus'] !== null)
            bad(path, 'a native payment binds no key, so its key fields are null');
        } else if ('via' in mo) {
          bad(`${path}.via`, 'is only for a native payment');
        }
        nullable(mo['keyOwner'], (v) => void text(v, `${path}.keyOwner`, CCD_ACCOUNT));
        nullable(mo['keyStatus'], (v) => void oneOf(v, `${path}.keyStatus`, STATUSES));
        nullable(mo['agentOwner'], (v) => void text(v, `${path}.agentOwner`, CCD_ACCOUNT));
        nullable(mo['agentStatus'], (v) => void oneOf(v, `${path}.agentStatus`, STATUSES));
        nullable(mo['tokenId'], (v) => void text(v, `${path}.tokenId`, TOKEN_ID));
      });
      if (accepted !== null && JSON.stringify(names) !== JSON.stringify(accepted))
        bad('body.decoded.matches', 'must list the accepted namespaces in policy order');
    }
    let selectedNamespace: string | null = null;
    nullable(o['selected'], (s) => {
      // a native selection names the owner of the agent, as agentOf says; an EVM one the owner of the key
      const ownerField = nativePayment ? 'owner' : 'keyOwner';
      const so = obj(
        s,
        'body.decoded.selected',
        ['namespace', ownerField, 'tokenId'],
        ['namespace', ownerField, 'tokenId'],
      );
      if (so) {
        if (namespace(so['namespace'], 'body.decoded.selected.namespace'))
          selectedNamespace = so['namespace'] as string;
        text(so[ownerField], `body.decoded.selected.${ownerField}`, CCD_ACCOUNT);
        text(so['tokenId'], 'body.decoded.selected.tokenId', TOKEN_ID);
      }
    });
    if (matched !== undefined && matched !== selectedNamespace)
      bad('body.binding.matched', 'must equal the selected namespace');
    nullable(o['agentUri'], (v) => void text(v, 'body.decoded.agentUri', undefined, MAX_URI));
    nullable(o['metadataHash'], (v) => void text(v, 'body.decoded.metadataHash', HEX64));
    nullable(o['agentWallet'], (v) => void text(v, 'body.decoded.agentWallet', CCD_ACCOUNT));
    nullable(o['agentWalletIsOwner'], (v) => {
      if (typeof v !== 'boolean') bad('body.decoded.agentWalletIsOwner', 'must be a boolean or null');
    });
  });
  if (body['decoded'] === null && matched !== undefined && matched !== null)
    bad('body.binding.matched', 'must be null when nothing was decoded');

  try {
    const policy = parsePolicyV2(body['policy'], { requireAcceptNamespaces: true });
    if (accepted !== null && JSON.stringify(policy.acceptNamespaces) !== JSON.stringify(accepted))
      bad('body.policy.acceptNamespaces', 'must equal body.binding.accepted');
  } catch (error) {
    bad('body.policy', `is invalid: ${error instanceof Error ? error.message : 'unreadable'}`);
  }
  text(body['policyHash'], 'body.policyHash', HEX64);

  const pin = obj(
    body['pin'],
    'body.pin',
    ['result', 'field', 'expected', 'got', 'previousSigner'],
    ['result'],
  );
  if (pin && oneOf(pin['result'], 'body.pin.result', ['none', 'pass', 'fail', 'continued'])) {
    if (pin['result'] === 'fail') {
      oneOf(pin['field'], 'body.pin.field', ['owner', 'token']);
      text(pin['expected'], 'body.pin.expected');
      text(pin['got'], 'body.pin.got');
    } else if (pin['result'] === 'continued') {
      text(pin['previousSigner'], 'body.pin.previousSigner', EVM_ADDRESS);
    }
    if (pin['result'] !== 'fail' && ('field' in pin || 'expected' in pin || 'got' in pin))
      bad('body.pin', 'has a mismatch detail without a failed pin');
    if (pin['result'] !== 'continued' && 'previousSigner' in pin)
      bad('body.pin.previousSigner', 'is only allowed for a continued pin');
    // a continuation is part of the policy that was applied, so that a replay can reach the same result from the receipt
    if (pin['result'] === 'continued') {
      const policyPin = (
        isRec(body['policy']) && isRec(body['policy']['pin']) ? body['policy']['pin'] : undefined
      ) as Rec | undefined;
      if (policyPin === undefined || policyPin['continuedFrom'] !== pin['previousSigner'])
        bad('body.pin', 'is continued, so body.policy.pin.continuedFrom must name the same previous signer');
    }
  }

  const verdict = obj(
    body['verdict'],
    'body.verdict',
    ['decision', 'reason', 'detail'],
    ['decision', 'reason'],
  );
  if (verdict) {
    const reason = verdict['reason'];
    const allReasons = [
      ...REASONS_WITHOUT_DETAIL,
      'precheck_failed',
      'unsupported_signature',
      'pin_mismatch',
      'chain_read_failed',
      'rate_limited',
      'binding_conflict',
      'module_untrusted',
      'mandate_violation',
      'attestation_invalid',
      'token_invalid',
    ];
    if (
      oneOf(verdict['decision'], 'body.verdict.decision', ['accept', 'refuse']) &&
      oneOf(reason, 'body.verdict.reason', allReasons)
    ) {
      if ((reason === 'accountable') !== (verdict['decision'] === 'accept'))
        bad('body.verdict', 'has a decision that does not match its reason');
      if (REASONS_WITHOUT_DETAIL.includes(reason as string)) {
        if ('detail' in verdict) bad('body.verdict.detail', 'is not allowed for this reason');
      } else if (reason === 'precheck_failed') {
        oneOf(verdict['detail'], 'body.verdict.detail', PRECHECK_DETAILS);
      } else if (reason === 'unsupported_signature') {
        oneOf(verdict['detail'], 'body.verdict.detail', UNSUPPORTED_DETAILS);
      } else if (reason === 'chain_read_failed') {
        if (typeof verdict['detail'] === 'string') {
          oneOf(verdict['detail'], 'body.verdict.detail', CHAIN_FAILURE_DETAILS);
        } else {
          // a cross-check that failed names both nodes
          const d = obj(
            verdict['detail'],
            'body.verdict.detail',
            ['kind', 'endpoints', 'pinned', 'reported'],
            ['kind', 'endpoints', 'pinned', 'reported'],
          );
          if (d) {
            oneOf(d['kind'], 'body.verdict.detail.kind', ['crosscheck_disagreement']);
            const eps = d['endpoints'];
            if (
              !Array.isArray(eps) ||
              eps.length !== 2 ||
              eps.some((e) => typeof e !== 'string' || !ENDPOINT.test(e))
            )
              bad('body.verdict.detail.endpoints', 'must be two endpoints');
            text(d['pinned'], 'body.verdict.detail.pinned', HEX64);
            if (d['reported'] !== null) text(d['reported'], 'body.verdict.detail.reported', HEX64);
          }
        }
      } else if (reason === 'mandate_violation') {
        const d = obj(verdict['detail'], 'body.verdict.detail', ['field'], ['field']);
        if (d)
          oneOf(d['field'], 'body.verdict.detail.field', [
            'malformed',
            'expired',
            'network',
            'asset',
            'max',
            'payee',
          ]);
      } else if (reason === 'attestation_invalid') {
        oneOf(verdict['detail'], 'body.verdict.detail', ATTESTATION_FAILURES);
      } else if (reason === 'token_invalid') {
        oneOf(verdict['detail'], 'body.verdict.detail', TOKEN_INVALID_DETAILS);
        if (!nativePayment) bad('body.verdict.reason', 'token_invalid belongs to a native payment');
      } else if (reason === 'module_untrusted') {
        const d = obj(
          verdict['detail'],
          'body.verdict.detail',
          ['registry', 'moduleRef'],
          ['registry', 'moduleRef'],
        );
        if (d) {
          oneOf(d['registry'], 'body.verdict.detail.registry', REGISTRY_ROLES);
          text(d['moduleRef'], 'body.verdict.detail.moduleRef', HEX64);
        }
      } else if (reason === 'rate_limited') {
        oneOf(verdict['detail'], 'body.verdict.detail', RATE_LIMIT_DETAILS);
      } else if (reason === 'binding_conflict') {
        const d = obj(verdict['detail'], 'body.verdict.detail', ['records'], ['records']);
        const records = d?.['records'];
        if (d && (!Array.isArray(records) || records.length < 2 || records.length > 6)) {
          bad('body.verdict.detail.records', 'must be an array of 2 to 6 records');
        } else if (Array.isArray(records)) {
          records.forEach((r: unknown, i: number) => {
            const path = `body.verdict.detail.records[${i}]`;
            const ro = obj(r, path, ['namespace', 'owner', 'status'], ['namespace', 'owner', 'status']);
            if (ro) {
              namespace(ro['namespace'], `${path}.namespace`);
              text(ro['owner'], `${path}.owner`, CCD_ACCOUNT);
              oneOf(ro['status'], `${path}.status`, STATUSES);
            }
          });
        }
      } else {
        const d = obj(
          verdict['detail'],
          'body.verdict.detail',
          ['field', 'expected', 'got'],
          ['field', 'expected', 'got'],
        );
        if (d) {
          oneOf(d['field'], 'body.verdict.detail.field', ['owner', 'token']);
          text(d['expected'], 'body.verdict.detail.expected');
          text(d['got'], 'body.verdict.detail.got');
        }
      }
    }
  }

  if ('context' in body) {
    const o = obj(body['context'], 'body.context', ['token', 'classification'], ['token', 'classification']);
    if (o) {
      text(o['token'], 'body.context.token', TOKEN_ID);
      oneOf(o['classification'], 'body.context.classification', CLASSIFICATIONS);
    }
  }
  if ('settle' in body) {
    const o = obj(body['settle'], 'body.settle', ['mode', 'verifyReceiptId'], ['mode', 'verifyReceiptId']);
    if (o) {
      oneOf(o['mode'], 'body.settle.mode', ['reused', 'reread']);
      text(o['verifyReceiptId'], 'body.settle.verifyReceiptId', HEX64);
    }
  }
  if ('recorder' in body) {
    const o = obj(body['recorder'], 'body.recorder', ['address', 'namespaces'], ['address']);
    if (o) {
      text(o['address'], 'body.recorder.address', ADDRESS);
      if ('namespaces' in o) {
        const list = o['namespaces'];
        if (!Array.isArray(list) || list.length === 0)
          problems.push('body.recorder.namespaces must be a non-empty array');
        else {
          const seen = new Set<string>();
          for (const entry of list) {
            if (typeof entry !== 'string' || !isNamespace(entry))
              problems.push('body.recorder.namespaces holds eip155 or eip155:<chainId> entries only');
            else if (seen.has(entry)) problems.push('body.recorder.namespaces must not repeat a namespace');
            else seen.add(entry);
          }
        }
      }
    }
  }
  return problems;
}
