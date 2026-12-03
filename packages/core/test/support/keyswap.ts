// Test support. Makes recorded reads for one key serve another key.
//
// A recording made for the demo payer key holds that key in three forms: as compressed-key hex inside the encoded
// parameters and the echoed returns, as a JSON array of numbers in the arguments, and as an array of decimal strings in
// the decoded returns. Replacing all three with another key's forms gives a recording in which that other key resolves to
// the same owner and the same agent. It is how a test gets two different signers that stand behind one agent token. The
// bytes are rewritten, not re-recorded, so these are constructed reads over a recorded shape.
import { bytesToHex, compressPublicKey, hexToBytes } from '../../src/index.js';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import type { RecordedCall } from './recorded-reader.js';
import type { Hex, X402Requirements } from '../../src/types.js';

/** The compressed public key of an account, as 66 lowercase hex characters. */
export const compressedOf = (account: PrivateKeyAccount): string =>
  bytesToHex(compressPublicKey(hexToBytes(account.publicKey)));

const numbers = (compressedHex: string): number[] => [...hexToBytes(compressedHex)];

/** The compressed key a recording was made for: the one its first ownerOfKey parameter names. */
export function originalKeyOf(calls: RecordedCall[]): string {
  const call = calls.find(
    (c) => c.method === 'encodeParameter' && (c.args as { entrypoint?: string }).entrypoint === 'ownerOfKey',
  );
  const bytes = (call?.args as { json?: { external_key?: { public_key?: number[] } } } | undefined)?.json
    ?.external_key?.public_key;
  if (!Array.isArray(bytes)) throw new Error('this recording holds no ownerOfKey read to take a key from');
  return bytesToHex(Uint8Array.from(bytes.map(Number)));
}

export function swapKey(calls: RecordedCall[], from: string, to: string): RecordedCall[] {
  let text = JSON.stringify(calls);
  const a = numbers(from);
  const b = numbers(to);
  text = text.split(from).join(to);
  text = text.split(JSON.stringify(a)).join(JSON.stringify(b));
  text = text.split(JSON.stringify(a.map(String))).join(JSON.stringify(b.map(String)));
  return JSON.parse(text) as RecordedCall[];
}

/** An EIP-3009 authorization for the requirements, signed by the account, valid around nowUnix. */
export async function signPaymentFor(
  account: PrivateKeyAccount,
  requirements: X402Requirements,
  nowUnix: number,
  nonceByte = 0xab,
): Promise<unknown> {
  const authorization = {
    from: account.address,
    to: requirements.payTo,
    value: requirements.amount,
    validAfter: '0',
    validBefore: String(nowUnix + (requirements.maxTimeoutSeconds ?? 60)),
    nonce: `0x${nonceByte.toString(16).padStart(2, '0').repeat(32)}`,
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
      from: authorization.from as Hex,
      to: authorization.to as Hex,
      value: BigInt(authorization.value),
      validAfter: 0n,
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as Hex,
    },
  });
  return { x402Version: 2, accepted: requirements, payload: { authorization, signature } };
}

export { privateKeyToAccount };
