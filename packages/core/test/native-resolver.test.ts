import { describe, expect, it } from 'vitest';
import { buildAdvert, preflightNative } from '../src/accountability.js';
import { TESTNET_GENESIS_HASH, TESTNET_REGISTRY } from '../src/registry.js';
import { ACCOUNTABILITY_EXTENSION_KEY } from '../src/extension-key.js';
import { MANDATE_KEY, buildMandate } from '../src/mandate.js';
import { finalizeReceiptV2, withSettlement } from '../src/receipt.js';
import { validateReceipt } from '../src/receipt-validate.js';
import { replay } from '../src/replay.js';
import { resolveV2 } from '../src/resolver-v2.js';
import type { Policy, X402Requirements } from '../src/types.js';
import type { ReceiptBodyV2, ReceiptV2 } from '../src/types-v2.js';
import { buildSponsoredTx, clone, throwawayAccount } from './support/ccd-tx.js';
import { WORLD_BLOCK, newWorld, nativeReader, type NativeWorld } from './support/native-world.js';
import { schemaErrorsV2 } from './support/schema.js';

// The whole resolution of a NATIVE Concordium payment, over a constructed chain (support/native-world.ts) and transactions made
// offline by the real SDK and signed with throwaway keys (support/ccd-tx.ts). Every verdict is also written as a receipt that
// the validator and the JSON Schema accept, and replayed from the receipt alone.
const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const TOKEN = '6b06000000000000';
const NOW = Math.floor(Date.parse(WORLD_BLOCK.slotTime) / 1000);
const MODULES = {
  keyRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
  agentRegistry: [{ moduleRef: 'c'.repeat(64), note: 'the constructed test world' }],
};

const sender = throwawayAccount();
const stranger = throwawayAccount();
const sponsor = throwawayAccount();
const seller = throwawayAccount();
const owner = throwawayAccount();

const requirements = (over: Partial<X402Requirements> = {}): X402Requirements => ({
  scheme: 'exact',
  network: NETWORK,
  asset: 'CCD',
  amount: '1000',
  payTo: seller.address,
  maxTimeoutSeconds: 60,
  extra: { feePayer: sponsor.address },
  ...over,
});
const policy = (over: Partial<Policy> = {}): Policy => ({
  id: 'native-test',
  version: '1',
  allowedNetworks: [NETWORK],
  ...over,
});
const world = (over: Partial<NativeWorld> = {}): NativeWorld =>
  newWorld({
    agents: { [TOKEN]: { owner: owner.address, wallet: sender.address } },
    keys: { [sender.address]: sender.keys, [stranger.address]: stranger.keys },
    ...over,
  });

interface Setup {
  /** Who signs the transaction. Default: the agent's registered wallet. */
  from?: typeof sender;
  /** Signs with this account's key but names `from` as the sender. */
  signWith?: typeof sender;
  /** The token the payment names. Default: the agent's. null: it names none. */
  token?: string | null;
  tx?: Partial<Parameters<typeof buildSponsoredTx>[0]>;
  /** Changes the transaction JSON after it was signed. */
  tamper?: (tx: Record<string, any>) => void;
  req?: Partial<X402Requirements>;
  world?: Partial<NativeWorld>;
  policy?: Partial<Policy>;
}
const paymentFor = async (s: Setup = {}) => {
  const req = requirements(s.req);
  const built = await buildSponsoredTx({
    sender: s.from ?? sender,
    sponsor: sponsor.address,
    payTo: seller.address,
    amount: BigInt(req.amount),
    expiry: NOW + 55,
    ...(s.signWith ? { signWith: s.signWith } : {}),
    ...s.tx,
  });
  const tx = clone(built.signedTransaction) as Record<string, any>;
  s.tamper?.(tx);
  const token = 'token' in s ? s.token : TOKEN;
  return {
    req,
    payload: {
      x402Version: 2,
      accepted: req,
      payload: { signedTransaction: tx },
      ...(token === null || token === undefined
        ? {}
        : { extensions: { [ACCOUNTABILITY_EXTENSION_KEY]: { agentToken: token } } }),
    },
  };
};
const run = async (s: Setup = {}) => {
  const w = world(s.world);
  const reader = nativeReader(w);
  const { req, payload } = await paymentFor(s);
  const resolution = await resolveV2({
    paymentPayload: payload,
    requirements: req,
    policy: policy(s.policy),
    reader,
    trustedModules: MODULES,
    nowUnix: NOW,
  });
  return { ...resolution, reader, world: w, req, payload };
};
const seal = (body: ReceiptBodyV2): Promise<ReceiptV2> => finalizeReceiptV2(body, {});
const offline = (w: NativeWorld) => ({
  reader: nativeReader(w),
  recorderAccountability: false,
  trustedModules: MODULES,
});
const failed = (report: { checks: { name: string; result: string }[] }): string[] =>
  report.checks.filter((c) => c.result === 'fail').map((c) => c.name);
/** The receipt is valid by the validator and the schema, and replays from the receipt alone against the same world. */
const sealedAndReplayed = async (r: { body: ReceiptBodyV2; world: NativeWorld }) => {
  const receipt = await seal(r.body);
  expect(validateReceipt(receipt)).toEqual([]);
  expect(schemaErrorsV2(receipt)).toEqual([]);
  const report = await replay(receipt, offline(r.world));
  expect(failed(report)).toEqual([]);
  expect(report.ok).toBe(true);
  return { receipt, report };
};

describe('an accepted native payment', () => {
  it('is accountable: the signature verifies, the agent is Active, the sender is its registered wallet', async () => {
    const r = await run();
    expect(r.verdict).toEqual({ decision: 'accept', reason: 'accountable' });
    expect(r.body.payment.payloadKind).toBe('ccd-exact-sponsored-v1');
    expect(r.body.payer).toEqual({ kind: 'ccd-account', address: sender.address, signature: 'verified' });
    expect(r.body.binding).toEqual({
      keyType: 'ccd-account',
      accepted: ['ccd-account'],
      matched: 'ccd-account',
    });
    expect(r.body.policy.acceptNamespaces).toEqual(['ccd-account']);
    // nothing in the receipt looks read from the key registry when it was not: the match is an agent-wallet binding with null
    // key fields, and the selection names the owner of the AGENT (agentOf), not a key owner
    expect(r.body.decoded?.matches).toEqual([
      {
        namespace: 'ccd-account',
        via: 'agent-wallet',
        keyOwner: null,
        keyStatus: null,
        agentOwner: owner.address,
        agentStatus: 'Active',
        tokenId: TOKEN,
      },
    ]);
    expect(r.body.decoded?.selected).toEqual({
      namespace: 'ccd-account',
      owner: owner.address,
      tokenId: TOKEN,
    });
    expect(JSON.stringify(r.body.decoded)).not.toContain('keyOwner":"');
    expect(r.body.decoded?.agentWallet).toBe(sender.address);
    expect(r.body.decoded?.agentWalletIsOwner).toBe(false);
    // the keys were read once, at the pinned block, and the response is recorded as a hash, not as keys
    expect(r.body.nodeReads).toHaveLength(1);
    expect(r.body.nodeReads?.[0]).toMatchObject({
      id: 'accountKeys',
      blockHash: WORLD_BLOCK.hash,
      account: sender.address,
    });
    expect(JSON.stringify(r.body)).not.toContain(sender.keys.credentials['0']!.keys['0']!.verifyKey);
    expect(r.body.reads.map((x) => `${x.id}${x.namespace ? `[${x.namespace}]` : ''}`)).toEqual([
      'agentOf[ccd-account]',
      'getAgentWallet',
    ]);
    expect(r.reader.calls).toEqual(['accountKeys', 'invoke:agentOf', 'invoke:getAgentWallet']);
    await sealedAndReplayed(r);
  });

  it('records a weak attribution when the agent wallet is its owner own account', async () => {
    const r = await run({
      world: { agents: { [TOKEN]: { owner: sender.address, wallet: sender.address } } },
    });
    expect(r.verdict.decision).toBe('accept');
    expect(r.body.decoded?.agentWalletIsOwner).toBe(true);
    await sealedAndReplayed(r);
  });

  it('is accepted for a protocol-level token transfer too, and the receipt records the decoded operation', async () => {
    const r = await run({ req: { asset: 'EUDemo', amount: '2500000' }, tx: { tokenId: 'EUDemo' } });
    expect(r.verdict.decision).toBe('accept');
    expect(r.body.payment).toMatchObject({
      payloadKind: 'ccd-exact-sponsored-v1',
      transaction: { kind: 'plt', asset: 'EUDemo', amount: '2500000', decimals: '6' },
    });
    await sealedAndReplayed(r);
  });

  it('records the token decimals it read at the pinned block, by response hash, and replays them', async () => {
    const r = await run({ req: { asset: 'EUDemo', amount: '2500000' }, tx: { tokenId: 'EUDemo' } });
    expect(r.body.nodeReads?.map((n) => n.id)).toEqual(['accountKeys', 'tokenInfo']);
    expect(r.body.nodeReads?.[1]).toMatchObject({
      id: 'tokenInfo',
      tokenId: 'EUDemo',
      blockHash: WORLD_BLOCK.hash,
    });
    // a CCD transfer reads no token
    expect((await run()).reader.calls).not.toContain('tokenInfo');
    await sealedAndReplayed(r);
  });

  it('holds no JSON number anywhere in the receipt', async () => {
    const r = await run();
    const numbers: unknown[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === 'number') numbers.push(v);
      else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(r.body);
    expect(numbers).toEqual([]);
  });
});

describe('refused before any chain read', () => {
  it('a payment that names no agent token: token_claim_missing, and nothing was read', async () => {
    const r = await run({ token: null });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'token_claim_missing' });
    expect(r.reader.calls).toEqual([]);
    expect(r.body.chain).toBeNull();
    expect(r.body.payer).toBeNull();
    await sealedAndReplayed(r);
  });

  it.each([
    [
      'one byte of the amount changed after signing',
      { tamper: (t: any) => void (t.payload.amount = '1001') },
      'amount_mismatch',
    ],
    [
      'another recipient',
      { tamper: (t: any) => void (t.payload.toAddress = stranger.address) },
      'pay_to_mismatch',
    ],
    [
      'a sponsor that is not the advertised fee payer',
      { tx: { sponsor: stranger.address } },
      'sponsor_not_fee_payer',
    ],
    ['a sender that sponsors itself', { tx: { sponsor: sender.address } }, 'sender_is_sponsor'],
    [
      'a signed execution energy above the cap',
      { tamper: (t: any) => void (t.header.executionEnergyAmount = 601) },
      'energy_too_high',
    ],
    ['an expiry in the past', { tx: { expiry: NOW } }, 'expired'],
    ['an expiry too far out', { tx: { expiry: NOW + 61 } }, 'expiry_too_far'],
  ] as [string, Setup, string][])('%s: %s', async (_name, setup, detail) => {
    const r = await run(setup);
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'precheck_failed', detail });
    expect(r.reader.calls).toEqual([]);
    await sealedAndReplayed(r);
  });

  it('a payload that is not a signed transaction is malformed', async () => {
    const r = await run({ tamper: (t) => void (t.version = 2) });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'precheck_failed', detail: 'malformed_payload' });
    expect(r.body.payment).toMatchObject({ payloadForm: 'malformed', transaction: null });
    await sealedAndReplayed(r);
  });
});

describe('the sender signature, against the keys at the pinned block', () => {
  it('a transaction changed after signing (the nonce, which no check but the signature sees): signature_mismatch, no payer', async () => {
    const r = await run({ tamper: (t) => void (t.header.nonce = 2) });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'signature_mismatch' });
    expect(r.body.payer).toBeNull();
    // the keys were read to check it; the agent was not read at all
    expect(r.reader.calls).toEqual(['accountKeys']);
    expect(r.body.reads).toEqual([]);
    expect(r.body.nodeReads).toHaveLength(1);
    await sealedAndReplayed(r);
  });

  it('a signature made with a key the account does not hold', async () => {
    const r = await run({ signWith: stranger });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'signature_mismatch' });
    expect(r.reader.calls).toEqual(['accountKeys']);
    await sealedAndReplayed(r);
  });

  it('an account the chain does not know', async () => {
    const unknown = throwawayAccount();
    const r = await run({ from: unknown });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'signature_mismatch' });
    expect(r.body.nodeReads?.[0]?.account).toBe(unknown.address);
    await sealedAndReplayed(r);
  });

  it('is judged on the keys the node holds, not on keys the payment brings: an account whose keys changed refuses the old signature', async () => {
    const rotated = throwawayAccount();
    const r = await run({
      world: { keys: { [sender.address]: { ...rotated.keys, accountAddress: sender.address } } },
    });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'signature_mismatch' });
    await sealedAndReplayed(r);
  });
});

describe('the claimed agent and its wallet', () => {
  it('a signed payment from an account that is not the agent wallet: wallet_mismatch, and the payer is still the verified account', async () => {
    const r = await run({ from: stranger });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'wallet_mismatch' });
    expect(r.body.payer).toEqual({ kind: 'ccd-account', address: stranger.address, signature: 'verified' });
    expect(r.body.reads.map((x) => x.id)).toEqual(['agentOf', 'getAgentWallet']);
    await sealedAndReplayed(r);
  });

  it('an agent with no registered wallet is a wallet_mismatch for every sender', async () => {
    const r = await run({ world: { agents: { [TOKEN]: { owner: owner.address, wallet: null } } } });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'wallet_mismatch' });
    await sealedAndReplayed(r);
  });

  it('a token that does not exist: wallet_mismatch (no agent, so no registered wallet to be), and the wallet is never read', async () => {
    const r = await run({ token: '0000000000000000' });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'wallet_mismatch' });
    expect(r.reader.calls).toEqual(['accountKeys', 'invoke:agentOf']);
    expect(r.body.decoded?.matches[0]).toMatchObject({
      via: 'agent-wallet',
      keyOwner: null,
      agentStatus: null,
    });
    await sealedAndReplayed(r);
  });

  it('an agent whose token is revoked refuses before the wallet is read, and its match is still a null-key binding', async () => {
    const r = await run({
      world: { agents: { [TOKEN]: { owner: owner.address, wallet: sender.address, status: 'Revoked' } } },
    });
    expect(r.body.decoded?.matches[0]).toMatchObject({
      via: 'agent-wallet',
      keyOwner: null,
      keyStatus: null,
      agentStatus: 'Revoked',
    });
    expect(r.reader.calls).not.toContain('invoke:getAgentWallet');
  });

  it('a revoked agent: key_bound_no_active_agent', async () => {
    const r = await run({
      world: { agents: { [TOKEN]: { owner: owner.address, wallet: sender.address, status: 'Revoked' } } },
    });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'key_bound_no_active_agent' });
    expect(r.reader.calls).toEqual(['accountKeys', 'invoke:agentOf']);
    await sealedAndReplayed(r);
  });

  it('a pin: another owner than the pinned one refuses pin_mismatch', async () => {
    const r = await run({ policy: { pin: { expectedOwner: stranger.address } } });
    expect(r.verdict).toMatchObject({ decision: 'refuse', reason: 'pin_mismatch' });
    await sealedAndReplayed(r);
  });

  it('a pin on the token that is the agent is a pass', async () => {
    const r = await run({ policy: { pin: { expectedOwner: owner.address, expectedToken: TOKEN } } });
    expect(r.verdict.decision).toBe('accept');
    expect(r.body.pin).toEqual({ result: 'pass' });
    await sealedAndReplayed(r);
  });
});

describe('a token transfer is written in the decimals the token has at the pinned block', () => {
  const token = { req: { asset: 'EUDemo', amount: '2500000' }, tx: { tokenId: 'EUDemo' } } as const;

  it('refuses a transfer written with other decimals, as token_invalid, after the signature and the agent were accepted', async () => {
    const r = await run({ ...token, tx: { tokenId: 'EUDemo', decimals: 2 } });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'token_invalid', detail: 'decimals_mismatch' });
    // the payer is the verified account, and the agent was accepted: only the token is wrong
    expect(r.body.payer).toEqual({ kind: 'ccd-account', address: sender.address, signature: 'verified' });
    expect(r.body.decoded?.selected).not.toBeNull();
    expect(r.body.nodeReads?.map((n) => n.id)).toEqual(['accountKeys', 'tokenInfo']);
    await sealedAndReplayed(r);
  });

  it('refuses a transfer of a token the chain does not know at that block', async () => {
    const r = await run({ ...token, world: { tokens: {} } });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'token_invalid', detail: 'unknown_token' });
    await sealedAndReplayed(r);
  });

  it('refuses when the chain says the token has other decimals than the transfer was written with', async () => {
    const r = await run({ ...token, world: { tokens: { EUDemo: 8 } } });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'token_invalid', detail: 'decimals_mismatch' });
    await sealedAndReplayed(r);
  });

  it('reads the token only for an agent that was accepted: a wrong wallet costs no token read', async () => {
    const r = await run({ ...token, from: stranger });
    expect(r.verdict.reason).toBe('wallet_mismatch');
    expect(r.reader.calls).not.toContain('tokenInfo');
  });

  it('a replay catches a token read that no longer reproduces, and a verdict edited past the decimals check', async () => {
    const r = await run(token);
    const receipt = await seal(r.body);
    const changed = await replay(receipt, offline(world({ tokens: { EUDemo: 8 } })));
    expect(failed(changed)).toContain('nodeRead.tokenInfo');
    const wrong = await run({ ...token, tx: { tokenId: 'EUDemo', decimals: 2 } });
    const forged = clone(wrong.body);
    forged.verdict = { decision: 'accept', reason: 'accountable' };
    expect((await replay(await seal(forged), offline(wrong.world))).ok).toBe(false);
  });
});

describe('the owner rules apply as on the EVM rail', () => {
  const mandate = (over: Partial<Parameters<typeof buildMandate>[0]> = {}): string =>
    buildMandate({ owner: owner.address, net: 'eip155:84532', exp: NOW + 86_400, ...over, max: '5000' });
  const withMandate = (text: string): Partial<NativeWorld> => ({
    metadata: { [TOKEN]: { [MANDATE_KEY]: Buffer.from(text, 'latin1').toString('hex') } },
  });

  it('a mandate for an eip155 network refuses a native payment under enforce, by design', async () => {
    const r = await run({ policy: { mandate: 'enforce' }, world: withMandate(mandate()) });
    expect(r.verdict).toEqual({
      decision: 'refuse',
      reason: 'mandate_violation',
      detail: { field: 'network' },
    });
    await sealedAndReplayed(r);
  });

  it('the same mandate under policy off is not read, and the payment is accepted', async () => {
    const r = await run({ world: withMandate(mandate()) });
    expect(r.verdict.decision).toBe('accept');
    expect(r.reader.calls).not.toContain('invoke:getMetadata');
  });

  it('require with no mandate: mandate_required', async () => {
    const r = await run({ policy: { mandate: 'require' } });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'mandate_required' });
    await sealedAndReplayed(r);
  });

  it('an owner attestation in record mode is checked after the wallet, and its absence is recorded, not refused', async () => {
    const r = await run({
      policy: {
        attestation: 'record',
        attestationRequirement: { maxAgeSeconds: 7200, statements: [{ type: 'minAge', years: 18 }] },
      },
    });
    expect(r.verdict.decision).toBe('accept');
    expect(r.body.decoded?.attestation?.status).toBe('absent');
    await sealedAndReplayed(r);
  });

  it('an owner attestation in require mode refuses a native payment of an owner with none: attestation_required', async () => {
    const r = await run({
      policy: {
        attestation: 'require',
        attestationRequirement: { maxAgeSeconds: 7200, statements: [{ type: 'minAge', years: 18 }] },
      },
    });
    expect(r.verdict).toEqual({ decision: 'refuse', reason: 'attestation_required' });
    await sealedAndReplayed(r);
  });

  it('a refused wallet is refused before the mandate is read', async () => {
    const r = await run({ from: stranger, policy: { mandate: 'enforce' }, world: withMandate(mandate()) });
    expect(r.verdict.reason).toBe('wallet_mismatch');
    expect(r.reader.calls).not.toContain('invoke:getMetadata');
  });
});

describe('what a replay catches', () => {
  it('a receipt whose body was edited no longer has its id', async () => {
    const r = await run();
    const receipt = await seal(r.body);
    const edited = clone(receipt);
    (edited.body.payment as any).transaction.amount = '1';
    const report = await replay(edited, offline(r.world));
    expect(failed(report)).toContain('receipt.id');
  });

  it('an agent whose wallet changed since is not what the receipt recorded: the wallet read differs', async () => {
    const r = await run();
    const w = world({ agents: { [TOKEN]: { owner: owner.address, wallet: stranger.address } } });
    const report = await replay(await seal(r.body), offline(w));
    expect(failed(report).some((n) => n.startsWith('read.getAgentWallet'))).toBe(true);
  });

  it('account keys that changed since: the recorded response hash no longer matches', async () => {
    const r = await run();
    const w = world({ keys: { [sender.address]: { ...stranger.keys, accountAddress: sender.address } } });
    const report = await replay(await seal(r.body), offline(w));
    expect(failed(report)).toContain('nodeRead.accountKeys');
    expect(failed(report)).toContain('payment.signature');
  });

  it('a receipt that records a payer for a payment whose signature does not verify fails', async () => {
    const r = await run({ tamper: (t) => void (t.header.nonce = 2) });
    const forged = clone(r.body);
    forged.payer = { kind: 'ccd-account', address: sender.address, signature: 'verified' };
    const report = await replay(await seal(forged), offline(r.world));
    expect(failed(report)).toContain('payment.signature');
  });

  it('a verdict edited to accept for a wallet that is not the sender fails the re-evaluation', async () => {
    const r = await run({ from: stranger });
    const forged = clone(r.body);
    forged.verdict = { decision: 'accept', reason: 'accountable' };
    const report = await replay(await seal(forged), offline(r.world));
    expect(report.ok).toBe(false);
  });
});

describe('the settlement of a native payment', () => {
  const HASH = 'd'.repeat(64);
  const record = (over: Record<string, unknown> = {}) => ({
    hash: HASH,
    blockHash: 'e'.repeat(64),
    finalized: true,
    success: true,
    sender: sender.address,
    sponsor: sponsor.address,
    type: 'transfer',
    recipient: seller.address,
    amount: '1000',
    asset: 'CCD',
    cost: '1234',
    ...over,
  });
  const settled = async (tx: Record<string, unknown> | undefined) => {
    const r = await run({ world: tx === undefined ? {} : { transactions: { [HASH]: record(tx) as never } } });
    const receipt = withSettlement(await seal(r.body), { network: NETWORK, transactionHash: HASH });
    expect(validateReceipt(receipt)).toEqual([]);
    expect(schemaErrorsV2(receipt)).toEqual([]);
    return replay(receipt, offline(r.world));
  };
  const settlementCheck = (report: { checks: { name: string; result: string; detail: string }[] }) =>
    report.checks.find((c) => c.name === 'settlement')!;

  it('passes when the transaction is finalized and is the payment: sender, recipient, amount, asset, sponsor', async () => {
    const check = settlementCheck(await settled({}));
    expect(check.result).toBe('pass');
    expect(check.detail).toContain('sponsored by');
    expect(check.detail).toContain('fee 1234 microCCD');
  });

  it.each([
    ['another recipient', { recipient: stranger.address }],
    ['another amount', { amount: '999' }],
    ['another asset', { asset: 'EUDemo' }],
    ['another sender', { sender: stranger.address }],
    ['another sponsor', { sponsor: stranger.address }],
    ['no sponsor', { sponsor: null }],
    ['not finalized', { finalized: false }],
    ['rejected by the chain', { success: false }],
  ])('fails for %s', async (_name, over) => {
    expect(settlementCheck(await settled(over)).result).toBe('fail');
  });

  it('fails when the node does not know the transaction', async () => {
    expect(settlementCheck(await settled(undefined)).result).toBe('fail');
  });

  it('a settlement on another network than the payment fails', async () => {
    const r = await run({ world: { transactions: { [HASH]: record() as never } } });
    const receipt = withSettlement(await seal(r.body), {
      network: 'ccd:00000000000000000000000000000000',
      transactionHash: HASH,
    });
    const report = await replay(receipt, offline(r.world));
    expect(settlementCheck(report).result).toBe('fail');
  });
});

describe('the agent preflight on the native rail agrees with the gate', () => {
  const advert = (mandate: 'off' | 'enforce' | 'require' = 'off') =>
    buildAdvert({
      policy: { ...policy(), mandate },
      paymentNetwork: 'eip155:84532',
      genesisHash: TESTNET_GENESIS_HASH,
      registry: TESTNET_REGISTRY,
    });
  const preflightFor = (
    w: NativeWorld,
    over: { from?: typeof sender; token?: string; mandate?: 'off' | 'enforce' | 'require' } = {},
  ) =>
    preflightNative({
      reader: nativeReader(w),
      advert: advert(over.mandate),
      sender: (over.from ?? sender).address,
      token: over.token ?? TOKEN,
      payment: { network: NETWORK, asset: 'CCD', payTo: seller.address, value: '1000' },
      trustedModules: MODULES,
      block: WORLD_BLOCK,
    });
  const mandateText = buildMandate({
    owner: owner.address,
    net: 'eip155:84532',
    exp: NOW + 86_400,
    max: '5000',
  });
  const withMandate = (): Partial<NativeWorld> => ({
    metadata: { [TOKEN]: { [MANDATE_KEY]: Buffer.from(mandateText, 'latin1').toString('hex') } },
  });

  const cases: [string, Setup, Parameters<typeof preflightFor>[1]][] = [
    ['the agent wallet', {}, {}],
    ['an account that is not the agent wallet', { from: stranger }, { from: stranger }],
    ['a token that does not exist', { token: '0000000000000000' }, { token: '0000000000000000' }],
    [
      'a revoked agent',
      { world: { agents: { [TOKEN]: { owner: owner.address, wallet: sender.address, status: 'Revoked' } } } },
      {},
    ],
    [
      'a mandate for another network, under enforce',
      { policy: { mandate: 'enforce' }, world: withMandate() },
      { mandate: 'enforce' },
    ],
  ];
  it.each(cases)('%s: the preflight verdict is the gate verdict', async (_name, setup, over) => {
    const gate = await run(setup);
    const pre = await preflightFor(world(setup.world), over);
    expect(pre.ran).toBe(true);
    if (pre.ran) expect(pre.verdict).toEqual(gate.verdict);
  });

  it('is run at a block the caller pinned, and says it cannot judge another network', async () => {
    const other = await preflightNative({
      reader: nativeReader(world({ genesis: 'f'.repeat(64) })),
      advert: advert(),
      sender: sender.address,
      token: TOKEN,
      payment: { network: NETWORK, asset: 'CCD', payTo: seller.address, value: '1000' },
    });
    expect(other.ran).toBe(false);
  });
});
