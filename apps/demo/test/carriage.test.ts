// Carriage of an owner attestation in the x402 payment payload, against the REAL x402 client and server code (no network).
// The question: can a client add a field to PaymentPayload.extensions["allegedly-autonomous"], beside `info`, and pass the
// seller's echo validation? And how big is the PAYMENT-SIGNATURE header then, with a real 3-statement presentation?
//
// Findings, in this file's tests: the field passes (the echo check reads `info` only, and extra keys are allowed); but with the
// presentation inline the header is 12.9 KB, so the agent uploads the presentation and the payment carries only its SHA-256.
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { x402Client } from '@x402/core/client';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import { x402ResourceServer } from '@x402/core/server';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import {
  ACCOUNTABILITY_EXTENSION_KEY,
  DEFAULT_POLICY,
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  buildAdvert,
  presentationRefOf,
} from '@allegedly-autonomous/core';
import { accountabilityDeclaration, accountabilityExtension } from '@allegedly-autonomous/gate';
import { loadAttestationFixture } from '../../../packages/core/test/support/attestation-world.js';

const fx = loadAttestationFixture();
const KEY = ACCOUNTABILITY_EXTENSION_KEY;
const account = privateKeyToAccount(generatePrivateKey());
const requirements = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: '0x1111111111111111111111111111111111111111',
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
};
const advert = buildAdvert({
  policy: { ...DEFAULT_POLICY, attestation: 'require', attestationRequirement: fx.requirement },
  paymentNetwork: 'eip155:84532',
  genesisHash: TESTNET_GENESIS_HASH,
  registry: TESTNET_REGISTRY,
});
const paymentRequired = {
  x402Version: 2,
  error: 'payment required',
  resource: { url: 'https://seller.example/paid' },
  accepts: [requirements],
  extensions: accountabilityDeclaration(advert),
};

/** A real x402 client that signs for real and adds `attestation` beside info, only when the server declared the key. */
const clientAdding = (attestation: unknown): x402Client => {
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: account });
  client.registerExtension({
    key: KEY,
    enrichPaymentPayload: (payload, required) =>
      Promise.resolve(
        required.extensions?.[KEY] === undefined || attestation === undefined
          ? payload
          : { ...payload, extensions: { ...payload.extensions, [KEY]: { attestation } } },
      ),
  });
  return client;
};
const server = (): x402ResourceServer =>
  new x402ResourceServer().registerExtension(accountabilityExtension());
const payloadWith = (attestation: unknown, required: unknown = paymentRequired) =>
  clientAdding(attestation).createPaymentPayload(required as never);
const referenceOf = { sha256: fx.presentationSha256 };

describe('a client-added attestation, beside info, in the echoed extension', () => {
  it('is merged by the real x402 client without touching what the server declared', async () => {
    const out = await payloadWith(referenceOf);
    const mine = out.extensions?.[KEY] as { info: unknown; schema: unknown; attestation: unknown };
    expect(mine.info).toEqual((paymentRequired.extensions[KEY] as { info: unknown }).info);
    expect(mine.schema).toEqual((paymentRequired.extensions[KEY] as { schema: unknown }).schema);
    expect(mine.attestation).toEqual(referenceOf);
    expect(presentationRefOf(out, KEY)).toBe(fx.presentationSha256);
  });

  it('passes the real seller-side echo validation, by reference and with the whole presentation inline', async () => {
    for (const attestation of [referenceOf, fx.presentation]) {
      const out = await payloadWith(attestation);
      expect(server().validateExtensions(paymentRequired as never, out)).toEqual({ valid: true });
    }
  });

  it('still catches a changed advertised field: the echo check is not weakened by the extra field', async () => {
    const out = await payloadWith(referenceOf);
    const mine = out.extensions![KEY] as { info: { mandate: string } };
    expect(mine.info.mandate).toBe('off');
    const tampered = {
      ...out,
      extensions: { ...out.extensions, [KEY]: { ...mine, info: { ...mine.info, mandate: 'require' } } },
    };
    expect(server().validateExtensions(paymentRequired as never, tampered as never)).toMatchObject({
      valid: false,
      invalidReason: 'extension_echo_mismatch',
    });
  });

  it('is added only when the server declared the key', async () => {
    const out = await payloadWith(referenceOf, { ...paymentRequired, extensions: undefined });
    expect(out.extensions).toBeUndefined();
  });
});

describe('the size of the PAYMENT-SIGNATURE header, measured with the real encoder', () => {
  it('is 12.9 KB with a real 3-statement presentation inline, over the 8 KB line, and small by reference', async () => {
    expect(fx.requirement.statements).toHaveLength(3);
    const inline = encodePaymentSignatureHeader(await payloadWith(fx.presentation));
    const byReference = encodePaymentSignatureHeader(await payloadWith(referenceOf));
    const none = encodePaymentSignatureHeader(await payloadWith(undefined));
    const parts = {
      presentationJson: JSON.stringify(fx.presentation).length,
      declaredExtensionJson: JSON.stringify(paymentRequired.extensions).length,
      headerInline: inline.length,
      headerByReference: byReference.length,
      headerWithoutAttestation: none.length,
      nodeDefaultMaxHeaderSize: http.maxHeaderSize,
    };
    if (process.env['AA_MEASURE_OUT'])
      writeFileSync(process.env['AA_MEASURE_OUT'], `${JSON.stringify(parts)}\n`);
    expect(parts.headerInline).toBeGreaterThan(8 * 1024);
    expect(parts.headerByReference).toBeLessThan(8 * 1024);
    expect(parts.headerByReference - parts.headerWithoutAttestation).toBeLessThan(200);
  });
});
