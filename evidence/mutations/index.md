# Mutation checks

68 mutation records. A mutation check changes one guard in the source (for example removes a check, or widens a limit), runs the tests that guard it, and expects some to fail; the source is then restored and its SHA-256 compared with the one taken before. The numbering is the one of the threat model (`spec/threat-model.md`, section 4: each row names the mutation, the file and the tests).

Where a record is published as a file, its path is given. The raw test-runner reports are not published (absolute paths of the machine); for those, the names of the tests that failed are listed here, read from the report.

Rows of the threat model that have no record of their own here (their result is the row and the tests it names): 1 to 13, 18 to 25, 88 to 122.

| Mutation | Part of the work     | Tests that failed | Record                         |
| -------- | -------------------- | ----------------- | ------------------------------ |
| 14       | attestation          | 10                | listed below                   |
| 15       | attestation          | 16                | listed below                   |
| 16       | attestation          | 4                 | listed below                   |
| 17       | attestation          | 7                 | listed below                   |
| 26       | attestation          | 9                 | listed below                   |
| 27       | attestation          | 4                 | listed below                   |
| 28       | attestation          | 4                 | listed below                   |
| 29       | attestation          | 3                 | listed below                   |
| 30       | attestation          | 6                 | listed below                   |
| 31       | attestation          | 4                 | listed below                   |
| 32       | attestation          | 4                 | listed below                   |
| 33       | attestation          | 3                 | listed below                   |
| 34       | attestation          | 1                 | listed below                   |
| 34b      | attestation          | 3                 | listed below                   |
| 35       | attestation          | 19                | listed below                   |
| 36       | attestation          | 1                 | listed below                   |
| 37       | native-payments      | 7                 | `evidence/mutations/` (copied) |
| 38       | native-payments      | 4                 | `evidence/mutations/` (copied) |
| 39       | native-payments      | 7                 | `evidence/mutations/` (copied) |
| 40       | native-payments      | 4                 | `evidence/mutations/` (copied) |
| 41       | native-payments      | 3                 | `evidence/mutations/` (copied) |
| 42       | native-payments      | 2                 | `evidence/mutations/` (copied) |
| 43       | native-payments      | 5                 | `evidence/mutations/` (copied) |
| 44       | native-payments      | 2                 | `evidence/mutations/` (copied) |
| 45       | native-payments      | 0                 | `evidence/mutations/` (copied) |
| 45b      | native-payments      | 1                 | `evidence/mutations/` (copied) |
| 46       | native-payments      | 1                 | `evidence/mutations/` (copied) |
| 47       | native-payments      | 4                 | `evidence/mutations/` (copied) |
| 48       | native-payments      | 4                 | `evidence/mutations/` (copied) |
| 49       | native-payments      | 1                 | `evidence/mutations/` (copied) |
| 50       | native-payments      | 15                | `evidence/mutations/` (copied) |
| 51       | native-payments      | 51                | `evidence/mutations/` (copied) |
| 52       | native-payments      | 2                 | `evidence/mutations/` (copied) |
| 53       | native-payments      | 1                 | `evidence/mutations/` (copied) |
| 54       | native-payments      | 4                 | `evidence/mutations/` (copied) |
| 55       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 56       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 57       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 58       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 59       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 60       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 61       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 62       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 63       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 64       | payee-and-onboarding | 0                 | `evidence/mutations/` (copied) |
| 65       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 66       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 67       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 68       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 69       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 70       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 71       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 72       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 73       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 74       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 75       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 76       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 77       | log-and-bundles      | 0                 | `evidence/mutations/` (copied) |
| 78       | mainnet-and-link     | 10                | `evidence/mutations/` (copied) |
| 79       | mainnet-and-link     | 1                 | `evidence/mutations/` (copied) |
| 80       | mainnet-and-link     | 7                 | `evidence/mutations/` (copied) |
| 81       | mainnet-and-link     | 1                 | `evidence/mutations/` (copied) |
| 82       | mainnet-and-link     | 2                 | `evidence/mutations/` (copied) |
| 83       | mainnet-and-link     | 2                 | `evidence/mutations/` (copied) |
| 84       | mainnet-and-link     | 3                 | `evidence/mutations/` (copied) |
| 85       | mainnet-and-link     | 2                 | `evidence/mutations/` (copied) |
| 86       | mainnet-and-link     | 1                 | `evidence/mutations/` (copied) |
| 87       | mainnet-and-link     | 1                 | `evidence/mutations/` (copied) |

## Source restored

For each group of records, how many of the mutated files had, after the restore, the same SHA-256 as before (read from the before and after hash files; a group with no such files is not listed).

| Part of the work       | Group                              | Files restored identically |
| ---------------------- | ---------------------------------- | -------------------------- |
| module-trust           | module trust and failover          | 4 of 4                     |
| mandates               | mandates and key rotation          | 4 of 4                     |
| cards-and-displacement | agent cards and takeover           | 4 of 4                     |
| attestation            | card fetch guard                   | 1 of 1                     |
| attestation            | attestation guards                 | 2 of 2                     |
| native-payments        | native rail                        | 9 of 9                     |
| payee-and-onboarding   | payee resolution and owner sponsor | 6 of 6                     |
| log-and-bundles        | receipt log and bundles            | 8 of 8                     |
| mainnet-and-link       | MCP output wrapping                | 4 of 4                     |

## Failing tests of the records that are not copied

### Mutation 14

- 169.254.169.254 is not public
- 169.254.0.1 is not public
- ::ffff:169.254.169.254 is not public
- 64:ff9b::a9fe:a9fe is not public
- refuses a host if ANY address it resolves to is not public, even when the first is
- refuses the address literal https://169.254.169.254/latest/meta-data/ without resolving anything
- refuses a redirect to the metadata address, and never connects to it
- refuses localhost, loopback and the metadata address without opening a connection
- with the real guard, refuses a URL that is not https or points inside, and no connection is attempted
- every IPv4 address in a blocked range is refused, in a range-biased sample too

### Mutation 15

- refuses a host that resolves to a private address, and never connects
- refuses a host if ANY address it resolves to is not public, even when the first is
- refuses the address literal https://127.0.0.1/x without resolving anything
- refuses the address literal https://[::1]/x without resolving anything
- refuses the address literal https://169.254.169.254/latest/meta-data/ without resolving anything
- refuses the address literal https://10.0.0.1/x without resolving anything
- refuses the address literal https://[fd00:ec2::254]/x without resolving anything
- refuses the address literal https://[::ffff:127.0.0.1]/x without resolving anything
- refuses the address literal https://0.0.0.0/x without resolving anything
- refuses the address literal https://192.168.1.1/x without resolving anything
- refuses a redirect to a host that resolves inside, and never connects to it
- refuses a redirect to a loopback literal, and never connects to it
- refuses a redirect to the metadata address, and never connects to it
- re-checks DNS on the redirect: a name that was public for the first request and is private now is refused
- refuses localhost, loopback and the metadata address without opening a connection
- with the real guard, refuses a URL that is not https or points inside, and no connection is attempted

### Mutation 16

- refuses a redirect to a host that resolves inside, and never connects to it
- refuses a redirect to a loopback literal, and never connects to it
- refuses a redirect to the metadata address, and never connects to it
- re-checks DNS on the redirect: a name that was public for the first request and is private now is refused

### Mutation 17

- ::ffff:127.0.0.1 is not public
- ::ffff:7f00:1 is not public
- ::ffff:10.0.0.1 is not public
- ::ffff:169.254.169.254 is not public
- ::ffff:192.168.1.1 is not public
- refuses the address literal https://[::ffff:127.0.0.1]/x without resolving anything
- an IPv4 address hidden inside an IPv6 form is judged as that IPv4 address, in all three forms

### Mutation 26

- is never valid unless the presentation hashes to the anchor
- hash: anything but the anchored presentation skips every other check
- a presentation that is not the anchored one is refused attestation_invalid on the hash
- accepts an agent whose attestation fails, and records the failure
- exits 1 and names the first failure for a presentation that is not the anchored one
- hash: one changed byte of the presentation, and no chain read is made
- proof: a proof that does not verify (one statement edited after proving)
- a failed attestation is accepted and recorded as failed
- refuses attestation_invalid naming hash

### Mutation 27

- owner: another account fails, and so does no account
- exits 1 for another owner than the one the presentation was made for
- owner: the credential belongs to another account than the agent owner
- refuses attestation_invalid naming owner

### Mutation 28

- status: only Active passes
- the first failure is the detail of a refusal, in the order of the checks
- status: a credential that is not yet active or has expired at the pinned block
- refuses attestation_invalid naming status

### Mutation 29

- freshness: exactly the maximum age passes, one millisecond over fails, by the two slot times
- freshness: the context block is older than the requirement allows, by the two slot times and nothing else
- refuses attestation_invalid naming freshness

### Mutation 30

- minAge: the exclusive upper bound is the day after the latest allowed birth date
- minAge: the same statement holds on one date and not on an earlier one
- on 1500 anchors, nonces, token addresses, birth cut-offs and statement bounds, from the fixed seed
- uses the default requirement when none is given, and a requirement the owner does not meet fails the statement
- statements: a requirement the proven statements do not meet, each on its own
- refuses attestation_invalid naming statement:minAge

### Mutation 31

- idNotExpired: the lower bound must be the pinned date or later
- the pinned date moves the statement bounds and nothing else does
- on 1500 anchors, nonces, token addresses, birth cut-offs and statement bounds, from the fixed seed
- statements: a requirement the proven statements do not meet, each on its own

### Mutation 32

- countryIn: every member of the proven set must be allowed
- on 1500 anchors, nonces, token addresses, birth cut-offs and statement bounds, from the fixed seed
- statements: a requirement the proven statements do not meet, each on its own
- refuses attestation_invalid naming statement:countryIn

### Mutation 33

- nonce: the wrong nonce and the wrong resource id both fail it, with different details
- exits 1 for another owner than the one the presentation was made for
- owner: the credential belongs to another account than the agent owner

### Mutation 34

- nonce: the wrong nonce and the wrong resource id both fail it, with different details

### Mutation 34b

- nonce: the wrong nonce and the wrong resource id both fail it, with different details
- resource id: a real proof whose nonce is right for this agent and owner and whose resource id is another string
- refuses a real presentation with the right nonce and a wrong resource id: attestation_invalid on nonce, through the resolver

### Mutation 35

- require accepts only a valid attestation
- the refusal names the first failed check
- "record" never refuses, and "require" never accepts an attestation that is not valid
- an agent with no attestation is refused attestation_required, unsettled, and the facilitator is never asked
- a presentation that is not the anchored one is refused attestation_invalid on the hash
- the refusal reaches the agent in the words of the response, naming the check
- refuses attestation_required when the payment names no presentation
- refuses attestation_required when the name has no upload behind it, or the store holds other bytes
- refuses attestation_required for a payment that carries the presentation itself instead of its hash
- refuses attestation_invalid naming hash
- refuses attestation_invalid naming proof
- refuses attestation_invalid naming status
- refuses attestation_invalid naming owner
- refuses attestation_invalid naming context
- refuses attestation_invalid naming freshness
- refuses attestation_invalid naming statement:countryIn
- refuses attestation_invalid naming statement:minAge
- fails when the recorded verdict does not follow from the recorded attestation

### Mutation 36

- refuses attestation_required when the name has no upload behind it, or the store holds other bytes
