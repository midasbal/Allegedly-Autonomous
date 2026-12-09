# Test runs

One line per recorded run of the test suite: 41 runs. The raw reports of the test runner are not published: they carry the absolute paths of the machine they ran on, and the larger ones are over 1 MB. The counts below are read from them.

A "full suite" run is every test of the repository (the live-network tests are skipped unless asked for). A fuzz run is the property-based suites with the seed named; the seed changes the random cases and not the properties.

| Date       | Part of the work     | Run                                                        | Tests | Passed | Failed | Skipped | Test files |
| ---------- | -------------------- | ---------------------------------------------------------- | ----- | ------ | ------ | ------- | ---------- |
| 2026-12-03 | log-and-bundles      | full suite (final)                                         | 2610  | 2603   | 0      | 7       | 102        |
| 2026-12-03 | log-and-bundles      | fuzz and property suites, seed 1                           | 113   | 113    | 0      | 0       | 14         |
| 2026-12-03 | log-and-bundles      | fuzz and property suites, seed 20261203                    | 113   | 113    | 0      | 0       | 14         |
| 2026-12-03 | log-and-bundles      | fuzz and property suites, seed 424242                      | 113   | 113    | 0      | 0       | 14         |
| 2026-12-03 | log-and-bundles      | fuzz and property suites, seed 7                           | 113   | 113    | 0      | 0       | 14         |
| 2026-12-03 | log-and-bundles      | fuzz and property suites, seed 99                          | 113   | 113    | 0      | 0       | 14         |
| 2026-12-03 | native-payments      | full suite (final)                                         | 2254  | 2247   | 0      | 7       | 83         |
| 2026-12-03 | native-payments      | full suite (full)                                          | 2217  | 2210   | 0      | 7       | 81         |
| 2026-12-03 | native-payments      | full suite (part1)                                         | 2244  | 2237   | 0      | 7       | 83         |
| 2026-12-03 | native-payments      | fuzz and property suites, seed 20261203                    | 96    | 96     | 0      | 0       | 11         |
| 2026-12-03 | native-payments      | fuzz and property suites, seed 424242                      | 96    | 95     | 1      | 0       | 11         |
| 2026-12-03 | payee-and-onboarding | full suite (baseline)                                      | 2399  | 2392   | 0      | 7       | 91         |
| 2026-12-03 | payee-and-onboarding | full suite (final)                                         | 2404  | 2397   | 0      | 7       | 91         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 1                           | 96    | 96     | 0      | 0       | 11         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 1                           | 103   | 103    | 0      | 0       | 13         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 20261203                    | 96    | 96     | 0      | 0       | 11         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 20261203                    | 103   | 103    | 0      | 0       | 13         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 424242                      | 96    | 96     | 0      | 0       | 11         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 424242                      | 103   | 103    | 0      | 0       | 13         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 7                           | 96    | 96     | 0      | 0       | 11         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 7                           | 103   | 103    | 0      | 0       | 13         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 99                          | 96    | 96     | 0      | 0       | 11         |
| 2026-12-03 | payee-and-onboarding | fuzz and property suites, seed 99                          | 103   | 103    | 0      | 0       | 13         |
| 2026-12-04 | mainnet-and-link     | full suite (final)                                         | 2767  | 2760   | 0      | 7       | 111        |
| 2026-12-04 | mainnet-and-link     | full suite (fix-final)                                     | 2813  | 2806   | 0      | 7       | 116        |
| 2026-12-04 | mainnet-and-link     | full suite (follow-final)                                  | 2877  | 2870   | 0      | 7       | 121        |
| 2026-12-04 | mainnet-and-link     | full suite (follow-final2)                                 | 2899  | 2892   | 0      | 7       | 121        |
| 2026-12-04 | mainnet-and-link     | full suite (follow-final3)                                 | 2911  | 2904   | 0      | 7       | 121        |
| 2026-12-04 | mainnet-and-link     | full suite (follow-final4)                                 | 2924  | 2917   | 0      | 7       | 122        |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites with the MCP tests, seed 20261203 | 15    | 15     | 0      | 0       | 1          |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites with the MCP tests, seed 424242   | 15    | 15     | 0      | 0       | 1          |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites, seed 20261203                    | 152   | 152    | 0      | 0       | 18         |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites, seed 20261203                    | 259   | 259    | 0      | 0       | 23         |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites, seed 20261203                    | 132   | 132    | 0      | 0       | 17         |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites, seed 424242                      | 152   | 152    | 0      | 0       | 18         |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites, seed 424242                      | 259   | 259    | 0      | 0       | 23         |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites, seed 424242                      | 132   | 132    | 0      | 0       | 17         |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites, seed null                        | 268   | 268    | 0      | 0       | 23         |
| 2026-12-04 | mainnet-and-link     | fuzz and property suites, seed null                        | 268   | 268    | 0      | 0       | 23         |
| 2026-12-09 | docs-and-notices     | full suite (first)                                         | 3354  | 3346   | 1      | 7       | 147        |
| 2026-12-09 | docs-and-notices     | full suite (final)                                         | 3354  | 3347   | 0      | 7       | 147        |

The first full run of 2026-12-09 had one failing test: `apps/web/test/round8.test.ts`, "Copy as Markdown has absolute links > names the site once, in lib/site.ts, and uses it for the Markdown and the metadata". It was a stale assertion about where a docs page's canonical address is written in the page source (the code moved into a shared function the same day; the behaviour did not change). The assertion was updated to the new place and the same claim, and the whole suite was run again: the final run passes. The 7 skipped tests are the same seven as in every full run above: the opt-in live-network tests (`bind-live`, `live` with its three scenarios, and two in `chain`) and one in `live-gate-receipts` that waits for live recordings.

Failures in any of these runs: 2 of 41 runs. (A run with failures is a run that was kept as evidence of the failing state, for example a baseline taken before a fix.)
