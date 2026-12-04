# Test runs

One line per recorded run of the test suite: 39 runs. The raw reports of the test runner are not published: they carry the absolute paths of the machine they ran on, and the larger ones are over 1 MB. The counts below are read from them.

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

Failures in any of these runs: 1 of 39 runs. (A run with failures is a run that was kept as evidence of the failing state, for example a baseline taken before a fix.)
