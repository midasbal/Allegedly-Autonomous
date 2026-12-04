# Review follow-up, sweep revision: mutation rows 114 to 116 (and one bug the tests found)

Same method as results.md: apply with the file tool, run `packages/core/test/secrets-sweep.test.ts` (fake secrets in temporary directories only), restore with the file tool, compare SHA-256 (`005f7810...ebedea6` before and after).

| # | Change | Killed by | Failing tests |
|---|--------|-----------|---------------|
| 114 | wallet export: `verifyKey` taken as a needle next to `signKey` | the rule table, the needle counts, the public verify key found in a root file | 3 |
| 115 | account index: `credId` removed from the public names | the rule table, the needle counts, a public credential id in a root file, the public address of account B, the exit-3 case for a public-only index | 5 |
| 116 | seed phrase: no whitespace-collapsed search | the seed phrase wrapped over lines | 1 |

Found by the tests, not by a mutation: a compact (single-line) JSON document is also "one printable word of 16 to 256 characters", so it was classified as a `token` and its whole text was the needle. A public-only account index became a token (exit 0, "clean") instead of exit 3. The token rule is now tried last and never applies to a JSON object or array.

## Address revision (rows 117 to 119)

Script hash before and after each restore: `91ce70dda2397113ba3906feae91ef0d8857894ce5e603b03f4537be392b89b6`.

| # | Change | Killed by | Failing tests |
|---|--------|-----------|---------------|
| 117 | `isPublicAddress` matches a Base58 pattern of 50 characters instead of decoding (Base58Check) | the look-alike with a bad checksum, the address beside a private value | 2 |
| 118 | `classify` keeps addresses among the needles | every address test, the address-map tests, the summary count | 7 |
| 119 | `--exclude` parsed and printed but not applied in the scan | the two exclude tests (a needle in an excluded directory must not be reported; a leak elsewhere must) | 2 |

Slip: the first restore of 119 used text that did not match (the file tool removes the whole line when the replacement is empty), so the mutant stayed applied for one more call; the line was put back and the hash matched.
