# Review follow-up, last two fixes: mutation rows 120 to 122

| # | Change | Killed by | Failing tests |
|---|--------|-----------|---------------|
| 120 | `looksLikeText` removed from `EVM_ADDRESS` (provenance.ts, hash before and after `7f9b7256...f6748d`) | positions.test.ts (the four EVM address positions: requirements payTo, authorization.to, authorization.from, check_payee payTo; the snapshot), provenance.test.ts (20 bytes of text planted as payTo, as the echo payTo and authorization.to, and as authorization.to alone, in resolve_payment, and as payTo in check_payee) | 8 |
| 121 | `payeeReasonOf` returns its argument without checking (payee.ts, hash before and after `b23479f3...98b206`) | payee-reason.test.ts (a gate reason outside the set must throw) | 1 |
| 122 | `PayeeResolution.reason` typed `PayeeReason \| string` again | the typecheck of payee-reason.test.ts: unused `@ts-expect-error` (TS2578). No vitest test can see a type. | typecheck |

Snapshot (`packages/mcp/test/__snapshots__/wrapped-positions.txt`): it changed by one placeholder address, `0x2222222222222222222222222222222222222222`, of the vector `mandate-refuse-payee-outside-list` and its live fixture `live-stage2/mandate-refuse-payee-outside-list`: wrapped at body.payment.requirements.payTo, body.payment.accepted.payTo and body.payment.authorization.to (2 receipts each). No other address changed. The address is made up for the mandate test: every byte is 0x22 (a quote), so it reads as text.
