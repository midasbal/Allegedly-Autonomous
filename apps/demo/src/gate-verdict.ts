// What would the gate say about this key, right now? The key signs a payment authorization for the given requirements and the
// authorization goes to the gate's verify hook, the same hook the seller runs, over the live registries. The authorization is
// never sent to a facilitator and never settles: only the gate's answer is kept. The gate runs over a COPY of the seller's
// pin book (when a path is given), so asking changes nothing the seller will later see: a key that is asked about does not
// get pinned, and a continuation is still a continuation when the real payment arrives.
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  DEFAULT_POLICY,
  GrpcWebChainReader,
  type AttestationRequirement,
  recorderFromAccount,
  type ChainReader,
  type Hex,
  type MandatePolicy,
  type PinResultV2,
  type ReceiptV2,
  type X402Requirements,
} from '@allegedly-autonomous/core';
import {
  AccountabilityGate,
  FilePinBook,
  FileReceiptStore,
  MemoryAttestationStore,
  runInScope,
  type RequestScope,
} from '@allegedly-autonomous/gate';
import { readKeyFile } from './key-file.js';

export interface GateVerdictInput {
  /** The path of the EVM key file that signs the authorization. Never printed. */
  keyFile: string;
  requirements: X402Requirements;
  reader?: ChainReader;
  /** The seller's pin book. It is copied and the copy is used, so the original is never written. */
  pinBookPath?: string;
  mandate?: MandatePolicy;
  /** The namespaces the gate accepts, in order. Default: the gate's default for the payment network. */
  acceptNamespaces?: string[];
  /** Where to write the receipt the gate made, as JSON, so it can be kept and replayed. The temporary store is thrown away. */
  receiptOut?: string;
  /** Unix seconds. Default: now. */
  nowUnix?: number;
  /** The attestation policy the gate runs with. Default: off. */
  attestation?: { mode: 'record' | 'require'; requirement: AttestationRequirement };
  /**
   * A presentation the agent "uploaded": it is kept in a throwaway store under its hash, and the payment names it by that hash,
   * as the real agent's payment does. Without it, the payment names none.
   */
  presentation?: unknown;
}

export interface GateVerdict {
  signer: string;
  /** True when the verify hook lets the payment through to the facilitator. */
  accepted: boolean;
  /** The gate's abort reason, e.g. aa_not_accountable:key_revoked, or "accepted". */
  reason: string;
  receiptId: string | null;
  pin: PinResultV2 | null;
  matched: string | null;
  /** The owner and agent token the gate selected, when it accepted. */
  selected: { namespace: string; keyOwner: string; tokenId: string } | null;
  mandate: string | null;
  /** What the receipt recorded about the owner attestation, when the policy asked for one. */
  attestation: NonNullable<ReceiptV2['body']['decoded']>['attestation'] | null;
  verdict: ReceiptV2['body']['verdict'] | null;
}

/** An authorization for the requirements, signed by the key, in the form the x402 payment payload holds it. */
export async function signedPayment(
  keyFile: string,
  requirements: X402Requirements,
  nowUnix: number,
  extensions?: Record<string, unknown>,
): Promise<{ payload: unknown; signer: string }> {
  const account = privateKeyToAccount(await readKeyFile(keyFile, 'payer'));
  const authorization = {
    from: account.address,
    to: requirements.payTo,
    value: requirements.amount,
    validAfter: '0',
    validBefore: String(nowUnix + (requirements.maxTimeoutSeconds ?? 60)),
    nonce: `0x${randomBytes(32).toString('hex')}`,
  };
  const signature = await account.signTypedData({
    domain: {
      name: requirements.extra?.name ?? 'USDC',
      version: requirements.extra?.version ?? '2',
      chainId: Number(requirements.network.split(':')[1]),
      verifyingContract: requirements.asset as Hex,
    },
    types: {
      TransferWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'TransferWithAuthorization',
    message: {
      from: authorization.from,
      to: authorization.to as Hex,
      value: BigInt(authorization.value),
      validAfter: 0n,
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as Hex,
    },
  });
  return {
    payload: {
      x402Version: 2,
      accepted: requirements,
      payload: { authorization, signature },
      ...(extensions ? { extensions } : {}),
    },
    signer: account.address,
  };
}

export async function gateVerdict(input: GateVerdictInput): Promise<GateVerdict> {
  const nowUnix = input.nowUnix ?? Math.floor(Date.now() / 1000);
  const attestations = new MemoryAttestationStore();
  const reference =
    input.presentation === undefined ? undefined : { sha256: await attestations.put(input.presentation) };
  const { payload, signer } = await signedPayment(
    input.keyFile,
    input.requirements,
    nowUnix,
    reference ? { [ACCOUNTABILITY_EXTENSION_KEY]: { attestation: reference } } : undefined,
  );
  const dir = mkdtempSync(join(tmpdir(), 'aa-gate-verdict-'));
  let store: FileReceiptStore | undefined;
  try {
    store = await FileReceiptStore.open({ dir: join(dir, 'receipts') });
    const pinFile = join(dir, 'pins.json');
    if (input.pinBookPath !== undefined && existsSync(input.pinBookPath))
      copyFileSync(input.pinBookPath, pinFile);
    const book = await FilePinBook.open(pinFile);
    // a receipt signer that exists only here: these receipts are thrown away with the directory
    const recorder = recorderFromAccount(privateKeyToAccount(generatePrivateKey()));
    const gate = new AccountabilityGate({
      reader: input.reader ?? new GrpcWebChainReader(),
      recorder,
      store,
      policy: {
        ...DEFAULT_POLICY,
        mandate: input.mandate ?? 'enforce',
        ...(input.acceptNamespaces ? { acceptNamespaces: input.acceptNamespaces } : {}),
        ...(input.attestation
          ? { attestation: input.attestation.mode, attestationRequirement: input.attestation.requirement }
          : {}),
      },
      attestations,
      tofu: { book, pin: 'owner' },
      now: () => nowUnix * 1000,
    });
    const scope: RequestScope = {};
    const out = await runInScope(scope, () =>
      gate.beforeVerify({ paymentPayload: payload, requirements: input.requirements }),
    );
    const receipt = (await store.list({ limit: 10 })).find((i) => i.receipt.id === scope.receiptId)
      ?.receipt as ReceiptV2 | undefined;
    if (input.receiptOut !== undefined && receipt !== undefined)
      writeFileSync(input.receiptOut, `${JSON.stringify(receipt, null, 2)}\n`);
    const accepted = out === undefined;
    return {
      signer,
      accepted,
      reason: accepted ? 'accepted' : ((out as { reason?: string }).reason ?? 'refused'),
      receiptId: scope.receiptId ?? null,
      pin: receipt?.body.pin ?? null,
      matched: receipt?.body.binding.matched ?? null,
      selected: receipt?.body.decoded?.selected ?? null,
      mandate: receipt?.body.decoded?.mandate?.status ?? null,
      attestation: receipt?.body.decoded?.attestation ?? null,
      verdict: receipt?.body.verdict ?? null,
    };
  } finally {
    await store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
