import { parsePolicy } from './policy.js';

// A strict structural validator for receipts read from untrusted JSON. It mirrors spec/receipt-v1.schema.json
// but is written by hand, because validating with a schema compiler would mean generating code at run time.
// It never throws: it returns a list of problems, and an empty list means the structure is sound.

const HEX64 = /^[0-9a-f]{64}$/;
const HEX_BYTES = /^([0-9a-f]{2})*$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const COMPRESSED_KEY = /^0[23][0-9a-f]{64}$/;
const UINT = /^(0|[1-9][0-9]{0,77})$/;
const UNIX = /^(0|[1-9][0-9]{0,14})$/;
const CCD_ACCOUNT = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
const TOKEN_ID = /^[0-9a-f]{16}$/;
const HEX32_PREFIXED = /^0x[0-9a-fA-F]{64}$/;
const SIGNATURE_65 = /^0x[0-9a-fA-F]{130}$/;
const NETWORK = /^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,64}$/;

const MAX_TEXT = 1024;
const MAX_SIGNATURE_TEXT = 16_384;
const MAX_HEX_CHARS = 131_072;
const MAX_READS = 8;

const READ_IDS = ['ownerOfKey', 'agentByExternalReference', 'agentOf'];
const CONTRACT_NAMES = ['CIS-8', 'CIS-8004'];
const STATUSES = ['Active', 'Revoked'];
const PAYLOAD_KINDS = ['eip3009', 'permit2', 'malformed'];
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
const REASONS_WITHOUT_DETAIL = [
  'accountable',
  'signature_mismatch',
  'key_not_bound',
  'key_revoked',
  'key_bound_no_active_agent',
  'owner_mismatch',
];

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

export function validateReceiptV1(value: unknown): string[] {
  const problems: string[] = [];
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
    ['v', 'id', 'body', 'recorderSignature', 'settlement'],
    ['v', 'id', 'body'],
  );
  if (!doc) return problems;
  if (doc['v'] !== '1') bad('receipt.v', 'must be "1"');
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
      text(s['transactionHash'], 'receipt.settlement.transactionHash', HEX32_PREFIXED);
    }
  }

  const body = obj(
    doc['body'],
    'body',
    [
      'type',
      'kind',
      'notice',
      'observedAtUnix',
      'payment',
      'recovered',
      'chain',
      'binding',
      'reads',
      'decoded',
      'policy',
      'policyHash',
      'pin',
      'verdict',
      'context',
      'settle',
      'recorder',
    ],
    [
      'type',
      'kind',
      'notice',
      'observedAtUnix',
      'payment',
      'recovered',
      'chain',
      'binding',
      'reads',
      'decoded',
      'policy',
      'policyHash',
      'pin',
      'verdict',
    ],
  );
  if (!body) return problems;
  if (body['type'] !== 'allegedly-autonomous/receipt') bad('body.type', 'is wrong');
  if (body['kind'] !== 'resolution') bad('body.kind', 'is wrong');
  if (body['notice'] !== 'Resolution receipt. Not proof of payment.') bad('body.notice', 'is wrong');
  text(body['observedAtUnix'], 'body.observedAtUnix', UNIX);

  // payment
  const payment = obj(
    body['payment'],
    'body.payment',
    ['requirements', 'payloadKind', 'accepted', 'authorization', 'signature', 'eip712'],
    ['requirements', 'payloadKind', 'accepted', 'authorization', 'signature', 'eip712'],
  );
  if (payment) {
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
    oneOf(payment['payloadKind'], 'body.payment.payloadKind', PAYLOAD_KINDS);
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

  nullable(body['recovered'], (r) => {
    const o = obj(r, 'body.recovered', ['publicKey', 'address'], ['publicKey', 'address']);
    if (o) {
      text(o['publicKey'], 'body.recovered.publicKey', COMPRESSED_KEY);
      text(o['address'], 'body.recovered.address', ADDRESS);
    }
  });

  nullable(body['chain'], (c) => {
    const o = obj(
      c,
      'body.chain',
      ['network', 'genesisHash', 'block', 'keyRegistry', 'agentRegistry'],
      ['network', 'genesisHash', 'block', 'keyRegistry', 'agentRegistry'],
    );
    if (!o) return;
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

  const binding = obj(body['binding'], 'body.binding', ['namespace', 'keyType'], ['namespace', 'keyType']);
  if (binding && (binding['namespace'] !== 'eip155' || binding['keyType'] !== 'secp256k1-compressed'))
    bad('body.binding', 'is wrong');

  if (!Array.isArray(body['reads']) || body['reads'].length > MAX_READS) {
    bad('body.reads', `must be an array of at most ${MAX_READS} reads`);
  } else {
    body['reads'].forEach((r: unknown, i: number) => {
      const path = `body.reads[${i}]`;
      const keys = ['id', 'contract', 'contractName', 'entrypoint', 'moduleRef', 'parameterHex', 'returnHex'];
      const o = obj(r, path, keys, keys);
      if (!o) return;
      oneOf(o['id'], `${path}.id`, READ_IDS);
      contract(o['contract'], `${path}.contract`);
      oneOf(o['contractName'], `${path}.contractName`, CONTRACT_NAMES);
      text(o['entrypoint'], `${path}.entrypoint`, undefined, 128);
      text(o['moduleRef'], `${path}.moduleRef`, HEX64);
      text(o['parameterHex'], `${path}.parameterHex`, HEX_BYTES, MAX_HEX_CHARS);
      text(o['returnHex'], `${path}.returnHex`, HEX_BYTES, MAX_HEX_CHARS);
    });
  }

  nullable(body['decoded'], (d) => {
    const keys = ['keyOwner', 'keyStatus', 'agentOwner', 'agentStatus', 'tokenId', 'agentWallet'];
    const o = obj(d, 'body.decoded', keys, keys);
    if (!o) return;
    nullable(o['keyOwner'], (v) => void text(v, 'body.decoded.keyOwner', CCD_ACCOUNT));
    nullable(o['keyStatus'], (v) => void oneOf(v, 'body.decoded.keyStatus', STATUSES));
    nullable(o['agentOwner'], (v) => void text(v, 'body.decoded.agentOwner', CCD_ACCOUNT));
    nullable(o['agentStatus'], (v) => void oneOf(v, 'body.decoded.agentStatus', STATUSES));
    nullable(o['tokenId'], (v) => void text(v, 'body.decoded.tokenId', TOKEN_ID));
    nullable(o['agentWallet'], (v) => void text(v, 'body.decoded.agentWallet', CCD_ACCOUNT));
  });

  try {
    parsePolicy(body['policy']);
  } catch (error) {
    bad('body.policy', `is invalid: ${error instanceof Error ? error.message : 'unreadable'}`);
  }
  text(body['policyHash'], 'body.policyHash', HEX64);

  const pin = obj(body['pin'], 'body.pin', ['result', 'field', 'expected', 'got'], ['result']);
  if (pin && oneOf(pin['result'], 'body.pin.result', ['none', 'pass', 'fail']) && pin['result'] === 'fail') {
    oneOf(pin['field'], 'body.pin.field', ['owner', 'token']);
    text(pin['expected'], 'body.pin.expected');
    text(pin['got'], 'body.pin.got');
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
        oneOf(verdict['detail'], 'body.verdict.detail', CHAIN_FAILURE_DETAILS);
      } else if (reason === 'rate_limited') {
        oneOf(verdict['detail'], 'body.verdict.detail', RATE_LIMIT_DETAILS);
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
    const o = obj(body['recorder'], 'body.recorder', ['address'], ['address']);
    if (o) text(o['address'], 'body.recorder.address', ADDRESS);
  }
  return problems;
}
