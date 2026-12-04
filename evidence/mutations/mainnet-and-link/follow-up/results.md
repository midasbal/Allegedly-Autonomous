# Review follow-up: mutation rows 104 to 113

Method: apply the change with the file tool, run the guard tests, restore with the file tool, check the SHA-256 of the file equals the one taken before.
All ten mutants were killed. None survived. Hashes after restore equal hashes before, for every file.

| # | Item | Change | Killed by | Failing tests |
|---|------|--------|-----------|---------------|
| 104 | F1 | `CCD_ACCOUNT` checks alphabet and length 50, not the Base58Check decode | positions.test.ts (F1 table), provenance.test.ts (planted as payTo through check_payee and resolve_payment) | 8 unit, 4 end to end |
| 105 | F2 | ECDSA signature length relaxed from exactly 130 hex digits to 128 or more | positions.test.ts (ECDSA signature, recorder signature) | 2 |
| 106 | F2 | `fixedHex` no longer refuses text written in hex | positions.test.ts (nonce, digest, receipt id, module ref, tx hash, metadata hash) | 6 |
| 107 | F3 | `attestation_invalid` removed from `VERDICT_REASONS_V2` in core | vocabulary.test.ts (real data is in the set), positions.test.ts (snapshot, plain-fields test) | 3 |
| 108 | F6 | `link check` writes with `process.stdout.write` instead of the context | output-guard.test.ts (hostile link check, static source scan), link.test.ts, terminal.test.ts | 9 |
| 109 | F6 | `guardContext` passes stderr through unguarded | output-guard.test.ts (probe, usage and unexpected errors, hostile inputs of the other commands) | 3 |
| 110 | F5 | hidden range `[0x2060, 0x206f]` cut back to `[0x2060, 0x2069]` | output-guard.test.ts, terminal.test.ts, untrusted.test.ts | 9 |
| 111 | F7 | protocol token id accepted by shape (`[A-Za-z0-9]{3,32}`) instead of the network's allow-list | positions.test.ts (token id by name) | 1 |
| 112 | F7 | `policy.id` accepted by shape instead of the default policy's id | provenance.test.ts (caller policy wrapped) | 1 |
| 113 | F3 | `hash_failed` removed from `ATTESTATION_CHECK_DETAILS` in core | vocabulary.test.ts, positions.test.ts (snapshot, plain-fields test) | 3 |

Slip inside the run: the first restore of 106 matched two identical lines and was refused by the file tool, so the mutant stayed applied for one more call; the hash then differed, the restore was redone with more context, and the hash matched.

Two things the mutations showed about the tests (observed):
- 109 (stderr unguarded) is caught only by the new output-guard.test.ts; the older terminal tests never wrote to stderr with hostile text.
- 112 is caught by the older provenance test and not by the snapshot, because every real receipt carries the default policy; the snapshot cannot tell a pattern from the id.
