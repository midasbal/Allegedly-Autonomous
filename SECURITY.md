# Security policy

## What this is

Allegedly Autonomous is a testnet prototype, built for the Concordium Trusted Agents Hackathon by one author. It runs on Concordium testnet and Base Sepolia. Nothing in it holds funds of value: the tokens are test tokens, the accounts are throwaway or demo accounts, and the identities behind them are self-asserted. There is **no bug bounty** and no reward for a report.

Even so, the design makes claims about what a receipt proves, what a key can and cannot do, and what a stranger can cost the service. A flaw in any of those is worth knowing about, and a report is welcome.

## Scope

In scope:

- **This repository**: the code in `packages/` and `apps/`, the specifications and test vectors in `spec/`, the recorded evidence in `evidence/`, and the scripts. For example: a way to make the resolver accept a payment it should refuse, a receipt that verifies when it should not, a way for text from a seller or a card to reach a model or a terminal as an instruction, or a secret committed by mistake.
- **The public service** behind the site (the seller and its gate, the facilitator and the fee sponsor, in `apps/demo`): for example a way past its limits, a way to make the sponsor sign something it should not, or a way to read what only the site's server may read.
- **The site** (`apps/web`, the app, the verifier and the docs): for example a way to make the forwarder or the node relay reach something it should not, or to leak the shared secret.

Out of scope, because they are not this project's to fix: the Concordium and Base networks and their contracts, wallets and what they show a user, the platforms the site and the service run on, and flaws in third-party libraries (report those to their authors). The threat model lists what it takes as out of scope in each section.

Please do not run load tests against the live service, try to exhaust the sponsor's daily budget, or use accounts or keys that are not yours.

## How to report

Report privately, with GitHub's private vulnerability reporting: open the **Security** tab of this repository and choose **Report a vulnerability**. Please do not open a public issue or a public pull request for a report: a public issue is not the place for one, and it tells everyone before there is a fix.

If you have found a private key, a seed phrase or another secret in the repository, report it the same way, and do not use it.

## What to include

- What you found, and what it lets someone do (the impact).
- Where it is: the file and function, the route, or the page.
- How to reproduce it: the steps, the input, and the version (the commit, or the date you saw it on the live site).
- Whether the live service or the site was involved, and what you sent to it.
- A suggested fix, if you have one. It is not needed.

Please leave out real secrets and anything that identifies other people.

## What happens after a report

The author reads reports and replies when possible: to say it was received, to ask questions if something is unclear, and to say whether it looks like a vulnerability, a known limit or neither. If it is a vulnerability, the author will work on a fix and say so when it is in. A reporter who wants to be named can be, once it is fixed.

This is a one-person hackathon project. There is **no response-time guarantee**, no promise of a fix by a date, and no bounty. Reports made in good faith, privately, within the scope above, are what this policy asks for.

## Known limits

Some limits are known and written down, and are not vulnerabilities to report on their own (a correction to what the documents say is still welcome):

- [`spec/threat-model.md`](spec/threat-model.md): the assets, the actors, the numbered invariants, and the honest limits, including section 5.
- The [Threat model](https://allegedly-autonomous.vercel.app/docs/threat-model) page of the docs: a summary of the same.
- The [Safety and limits](https://allegedly-autonomous.vercel.app/docs/safety-and-limits) page of the docs: what is test money, what is capped, what the service keeps, and what a receipt cannot tell you.
