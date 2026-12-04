/**
 * Every size limit of the MCP server. Inputs are checked against these before anything is parsed or read from a chain, and the
 * transport refuses a message larger than `messageBytes` before it is decoded at all.
 */
export const LIMITS = {
  /** A decoded x402 PaymentPayload, or the base64 text of the PAYMENT-SIGNATURE header. */
  paymentBytes: 65_536,
  /** x402 payment requirements. */
  requirementsBytes: 16_384,
  /** A resolver policy. */
  policyBytes: 16_384,
  /** A seller's whole PaymentRequired answer. */
  paymentRequiredBytes: 65_536,
  /** A receipt (a receipt with an attached presentation is the largest). */
  receiptBytes: 1_048_576,
  /** A dispute bundle. */
  bundleBytes: 4_194_304,
  /** A binding proof file. */
  proofBytes: 16_384,
  /** The most nodes (keys and array entries) one tool input may hold. */
  inputElements: 200_000,
  /** One line of the stdio transport. Larger than the largest input plus its framing. */
  messageBytes: 6_291_456,
  /** One untrusted string, in characters. A longer one is cut and marked as cut. */
  untrustedChars: 240,
  /** All untrusted text of one result, in characters. Past it every further string is returned empty and marked as cut. */
  untrustedTotalChars: 16_000,
  /** The longest an untrusted object key may be before the key itself is treated as untrusted text. */
  keyChars: 64,
  /** The deepest a result may nest before the rest is dropped. */
  depth: 24,
  /** Tool calls run at once. The rest are refused as busy, not queued. */
  inFlight: 2,
  /** The most namespaces key_status reads. */
  namespaces: 4,
} as const;

/** The size in bytes of a value as JSON, or Infinity when it cannot be written as JSON. */
export function jsonBytes(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? 0 : Buffer.byteLength(text);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
