// The User docs. Every sentence is from the repository (the README, the specs, the threat model, the code); a page's Source list says
// which files. A number is never typed here: it comes from the facts.

import { lifecycleMarkdown } from '../diagrams';
import { fmt, type DocsFacts } from '../facts';
import type { Page } from '../model';
import { FAQ, MAINNET_SENTENCE } from '../../site';
import { messageFor, REFUSAL_GROUPS } from '../../app/refusals';
import { CHECK_NOTE_LIST } from '../../app/check-notes';
import { STEP_COPY } from '../../app/case-model';
import { callout, cards, h2, h3, ol, p, source, table, ul, visual } from './build';

const refusalsMarkdown = (): string =>
  REFUSAL_GROUPS.map(
    (g) => `${g.title}: ${g.codes.map((c) => `${c} (${messageFor(c).title})`).join('; ')}.`,
  ).join(' ');

const checkNotesMarkdown = (): string =>
  CHECK_NOTE_LIST.map((c) => `\`${c.check}\` ${c.result}${c.reason ? ` (${c.reason})` : ''}: ${c.note}`).join(
    ' ',
  );
export function userPages(f: DocsFacts): Page[] {
  const price = f.priceUsdc;

  const introduction: Page = {
    slug: 'introduction',
    group: 'user',
    title: 'Introduction',
    summary:
      'Allegedly Autonomous ties an AI agent’s payment key to an owner on Concordium, so a payment resolves to someone accountable, and it records the result as a receipt that anyone can replay.',
    blocks: [
      h2('What it is'),
      p(
        'An AI agent that pays from its own EVM key, for example on Base, is normally just an address. A payment made with the x402 protocol carries an address and a signature, and says nothing about who stands behind them.',
      ),
      p(
        'Allegedly Autonomous takes that signature, recovers the signer’s public key, and looks the key up in two Concordium contracts: the **CIS-8 key registry**, which says which Concordium account a key is bound to, and the **CIS-8004 agent registry**, which says which agent stands behind the key and whether it is active. It reads them straight from a Concordium node, at one finalized block. It accepts the payment only if an active agent with the same owner stands behind the key, and it writes the result down as a **receipt**.',
      ),
      p(
        'Anyone can replay a receipt: the same block is read again, every read is compared with what the receipt recorded, and the verdict is derived again, without trusting the seller.',
      ),
      callout(
        'limit',
        'Traceability and evidence, not enforcement',
        'It cannot unmask the owner, freeze funds or stop a payment by itself. A receipt records what was resolved at one finalized block. It is not proof that a payment settled. And on testnet the identity is self-asserted: the testnet identity provider checks no document, so “identity-backed owner” says nothing about a real person there.',
      ),
      h2('The system in numbers'),
      p(
        'These numbers are read from the repository when the docs are built, apart from the last one, which your browser asks the service for.',
      ),
      visual(
        'stats',
        'The repository in numbers',
        `${f.n.receipts} receipts in the evidence folder; ${f.n.txTotal} recorded transactions (${f.n.txBase} on Base Sepolia, ${f.n.txCcd} on Concordium testnet); ${f.n.evidenceFiles} evidence files; ${f.n.liveChecks} checks in a replay of the live payment receipt; ${fmt(f.n.tests)} tests in the last full run recorded (${f.testsDate}), ${f.n.testsFailed} failing and ${f.n.testsSkipped} skipped; and how many sponsored transactions the sponsor can still pay for today, asked of the service live.`,
      ),
      h2('Where it runs'),
      p(
        `The registries and the owner’s account are on Concordium testnet, and payments are on Base Sepolia (the demo seller asks for ${price} USDC). ${MAINNET_SENTENCE}`,
      ),
      h2('Where to go next'),
      cards(
        {
          title: 'How it works',
          text: 'The lifecycle from a bare key to a receipt: bind, pay, replay, revoke, refuse, and what each stage proves.',
          href: '/docs/how-it-works',
        },
        {
          title: 'Try it',
          text: `The guided app: ${f.n.appSteps} steps, what each wallet asks you to sign, and what it costs you.`,
          href: '/docs/try-it',
        },
        {
          title: 'Reading a receipt',
          text: 'A real receipt as the card, every part labelled, and the refusal that followed it.',
          href: '/docs/reading-a-receipt',
        },
        {
          title: 'Verifying a receipt',
          text: 'Replay a receipt live in your browser, against Concordium, with no wallet and no account.',
          href: '/docs/verifying-a-receipt',
        },
        {
          title: 'Architecture',
          text: 'The real system as a drawing: your browser, this site, the public service, and the two chains.',
          href: '/docs/architecture',
        },
        {
          title: 'Evidence',
          text: 'What the system did on the live testnets, as files, and how to replay any of them.',
          href: '/docs/evidence',
        },
      ),
      source('README.md', 'spec/threat-model.md', 'evidence/README.md'),
    ],
  };

  const howItWorks: Page = {
    slug: 'how-it-works',
    group: 'user',
    title: 'How it works',
    summary:
      'Five stages take a key that is only an address to a receipt anyone can check: bind, pay, replay, revoke, refuse.',
    blocks: [
      h2('The lifecycle'),
      p('Each stage says who acts, what happens, what it proves and, as important, what it does not prove.'),
      visual('lifecycle', 'The lifecycle: bind, pay, replay, revoke, refuse', lifecycleMarkdown(f)),
      h2('What a verdict is read from'),
      p(
        'Every verdict is read from one finalized Concordium block, and the receipt names that block. At that block the gate reads:',
      ),
      ul(
        'the **CIS-8 key registry**: which Concordium account, if any, the key is bound to, and whether that binding is active;',
        'the **CIS-8004 agent registry**: which agent, if any, points at the key, who owns it, and whether it is active;',
        'for every key namespace the seller accepts: by default `eip155:84532` (Base Sepolia) and then the older bare `eip155`. The most specific namespace that has an active key and an active agent with the same owner is the one that counts. If two namespaces hold records with different owners, the gate refuses with `binding_conflict` rather than guess.',
      ),
      p(
        'It accepts only if the key is active, the agent is active and both have the same owner. Otherwise it refuses with one of a few reasons: `key_not_bound`, `key_revoked`, `key_bound_no_active_agent`, `owner_mismatch`, and the others listed on [Refusals explained](/docs/refusals-explained).',
      ),
      h2('Why a revocation is not instant'),
      p(
        'The gate reads finalized blocks. When an owner revokes the agent, the revocation shows on the gate’s next read of a finalized block, and the gate refuses from then on. Until then a stolen key is still accepted as the agent. That is a limit of the design, and the threat model says so. What the design gives instead is a paper trail: every accepted payment names an owner, a block and the registries read.',
      ),
      callout(
        'limit',
        'A stolen key',
        'Nothing here stops a stolen key from paying until its owner revokes the agent and the revocation is read. A seller that runs the owner’s mandate can also limit what it accepts; a mandate does not limit what the key can sign.',
      ),
      h2('Two rails'),
      p(
        'The demo and the app use the EVM rail: an agent’s key signs an EIP-3009 payment authorization, and the key is looked up. The code also has a native Concordium rail, where the payer is a Concordium account and no key is looked up: the payment names its agent, and the gate accepts only if that agent’s registered wallet is the sender. The app does not use the native rail.',
      ),
      source(
        'README.md',
        'spec/threat-model.md',
        'packages/core/src/decide-v2.ts',
        'packages/core/src/namespaces.ts',
        'apps/web/src/lib/site.ts',
      ),
    ],
  };

  const stepRows = [
    [
      'A. Connect both wallets',
      'Both',
      'To connect and share an account.',
      'The page needs the owner’s Concordium account and the address of the agent’s key. No key leaves a wallet: the page only asks each wallet to sign.',
    ],
    [
      'B. Sign the binding proof',
      'MetaMask',
      'Two signed messages: one that only reveals the agent key’s public key, and the binding proof.',
      'The proof names your Concordium account, the key registry and the chain (`eip155:84532`), so only that account can bind the key. The page checks the proof itself before anything is sent.',
    ],
    [
      'C. Bind the key, register the agent',
      'Concordium wallet',
      'For each of two transactions: sign the sponsor’s request, then approve the sponsored transaction.',
      'The first binds the key to your account in the CIS-8 registry, the second registers the agent in CIS-8004. The sponsor asks you to prove control of the account before it spends anything.',
    ],
    [
      'D. Check the seller',
      'None',
      'Nothing to sign.',
      'The page resolves the seller’s claim about who stands behind its address against the registries, from your browser.',
    ],
    [
      'E. Pay',
      'MetaMask',
      `A payment of ${price} USDC (typed data, an EIP-3009 authorization).`,
      'It lets the facilitator move that amount to the seller. The facilitator pays the gas, so you need test USDC and no ETH.',
    ],
    [
      'F. Replay the receipt',
      'None',
      'Nothing to sign.',
      'Every chain read the receipt recorded is made again from a Concordium node, in your browser.',
    ],
    [
      'G. Revoke the agent',
      'Concordium wallet',
      'The same two prompts: sign the sponsor’s request, approve the sponsored transaction.',
      'It ends the agent in the registry, with one more sponsored transaction.',
    ],
    [
      'H. Pay again',
      'MetaMask',
      'The same payment.',
      'Once your revocation is visible at a finalized block, the key no longer resolves to an active agent, and the payment is refused. The refusal is a receipt too.',
    ],
  ];

  const tryIt: Page = {
    slug: 'try-it',
    group: 'user',
    title: 'Try it',
    summary:
      'The guided case file at /app, step by step: what you need, what each wallet asks you to sign and why, and what it costs you.',
    blocks: [
      h2('What you need'),
      ul(
        'A desktop browser with the **Concordium Wallet for Web**, on testnet, with an account. That account is the owner. (The version the app was tested with is 2.12.2.)',
        '**MetaMask**, on Base Sepolia, with an account. That account is the agent’s key; the app offers to switch the network and to add Base Sepolia if MetaMask does not know it.',
        `**${price} USDC of test USDC** on Base Sepolia, for the payment. It is free from Circle’s faucet at faucet.circle.com: choose Base Sepolia and USDC. The site cannot send it to you.`,
        'No testnet CCD and no ETH: the sponsor pays the Concordium fees and the facilitator pays the gas.',
      ),
      callout(
        'note',
        'Everything is test money',
        `The app runs on Concordium testnet and Base Sepolia only. ${MAINNET_SENTENCE} The progress it keeps lives in your browser: “Start over” clears it and changes nothing on any chain.`,
      ),
      h2('The steps'),
      p(
        `The app is a case file with ${f.n.appSteps} steps. Each step leaves an exhibit in the dossier beside it, with a link you can check yourself.`,
      ),
      visual(
        'app-steps',
        `The ${f.n.appSteps} steps of the app`,
        STEP_COPY.map((s) => `${s.letter}. ${s.lines.join(' ')} ${s.sentence}`).join(' '),
      ),
      h2('What each wallet asks you to sign, and why'),
      table(['Step', 'Wallet', 'What it asks', 'Why'], stepRows, 'What each wallet is asked, by step'),
      h2('What it costs you'),
      p(
        `Nothing on Concordium: the sponsor pays the fees of the bind, the registration and the revoke, within limits. A journey is three sponsored transactions. The sponsor allows a fixed number in any rolling day for each account, for each client address and in all, against a daily budget of ${fmt(f.n.sponsorDailyCcd)} CCD. The code’s defaults are ${f.n.sponsoredAccountPerDay}, ${f.n.sponsoredClientPerDay} and ${f.n.sponsoredGlobalPerDay}; the running service sets its own and reports them, and the app and [Safety and limits](/docs/safety-and-limits) show what it reports. On Base Sepolia, the payment is ${price} USDC of test money.`,
      ),
      h2('If something goes wrong'),
      p(
        'Every message the app can show has a plain explanation and a next step, listed on [Refusals explained](/docs/refusals-explained). The final step is meant to end in a refusal: that is the point of the case.',
      ),
      source(
        'apps/web/src/lib/app/case-model.ts',
        'apps/web/src/lib/app/config.ts',
        'apps/web/src/components/app/case-context.tsx',
        'apps/demo/src/public/sponsor.ts',
      ),
    ],
  };

  const readingReceipt: Page = {
    slug: 'reading-a-receipt',
    group: 'user',
    title: 'Reading a receipt',
    summary:
      'A real receipt from the live run, shown as the card with every part labelled, and then the refusal that followed it.',
    blocks: [
      h2('A payment receipt, part by part'),
      p(
        'This is the receipt of the payment made in the live run of 9 December 2026, kept unchanged in the evidence folder (it is sample S5 of the verifier). Hover or focus a part, or pick it in the list, to see what it is, where it sits in the receipt’s JSON, and what the real receipt holds there.',
      ),
      visual(
        'receipt-labelled',
        'The live payment receipt, labelled',
        'The card of the live payment receipt with every part labelled: the receipt id, what the receipt is (a resolution receipt, not proof of payment), the verdict, the rail, the amount, the payer key, the owner, the agent token, the finalized block, its time, the settlement transaction, the recorder’s signature, the replay line and the two machine-readable lines at the foot. The labels and their explanations are the same as in the list on the page.',
      ),
      h2('The refusal that came after'),
      p(
        'In the same run the owner revoked the agent, and the same key paid again. The gate refused, and wrote a refusal receipt. Here the two are side by side.',
      ),
      visual(
        'receipt-pair',
        'The payment receipt and the refusal receipt',
        'Two cards. Left: an accountable payment, with an owner, an agent token and a settlement. Right: the refusal of the same key after its agent was revoked, with the verdict key_bound_no_active_agent, the key’s owner as the registry recorded it, and no settlement.',
      ),
      table(
        ['Part', 'The payment receipt', 'The refusal receipt'],
        [
          ['Verdict (`body.verdict`)', '`accept`, `accountable`', '`refuse`, `key_bound_no_active_agent`'],
          [
            'What was selected (`body.decoded.selected`)',
            'The namespace, the owner and the agent token that stood behind the key.',
            'Nothing: no active agent stood behind the key, so nothing was selected.',
          ],
          [
            'What the registries held (`body.decoded.matches`)',
            'The key and the agent, both active, with the same owner.',
            'The key, active and bound to an owner, and no agent behind it.',
          ],
          ['Why (`body.context`)', 'Not present.', 'Records that the agent is revoked.'],
          [
            'Settlement (`settlement`)',
            'The Base Sepolia transaction that settled the payment.',
            'None: no money moved.',
          ],
        ],
        'The differences between the two receipts',
      ),
      p(
        'The refusal card shows the key’s owner as the registry recorded it, because the key is still bound; what is missing is an agent behind it. A refusal is as replayable as an acceptance.',
      ),
      h2('What a receipt proves, and what it does not'),
      callout(
        'proof',
        'What it proves',
        'At one finalized Concordium block, the key that signed the payment’s authorization was (or was not) bound to an active agent with the same owner; the receipt’s id is the SHA-256 of its body, so the body cannot change without the id changing; the recorder signed that id; and a replay agrees with the registries the receipt names.',
      ),
      callout(
        'limit',
        'What it does not prove',
        'That a payment settled: a receipt is a resolution, not a payment, and says so in its own body (“Resolution receipt. Not proof of payment.”). That the registries it reads are the right ones. That the owner is a real person: on testnet the identity is self-asserted.',
      ),
      h2('The settlement addendum'),
      p(
        'The Base Sepolia transaction that settled a payment is added after the fact, next to the signed body, as `settlement`. It is outside the hashed body and is not signed, so adding it does not change the id. A replay with a Base Sepolia endpoint checks that the token emitted an `AuthorizationUsed` event for this payer and nonce, which ties the transaction to the authorization whose signer was resolved. It is not a proof of anything else about the payment.',
      ),
      source(
        'spec/receipt-v2.schema.json',
        'evidence/live-run-2026-12-09/README.md',
        'packages/core/src/receipt.ts',
      ),
    ],
  };

  const verifying: Page = {
    slug: 'verifying-a-receipt',
    group: 'user',
    title: 'Verifying a receipt',
    summary:
      'Replay a receipt in your browser against Concordium, with no wallet and no account, and know what each result means.',
    blocks: [
      h2('Replay one now'),
      p(
        'This is the verifier’s own replay, the one at /app/verify, on the receipt of the live run. It starts when you press the button, and your browser does everything: it reads Concordium testnet at the block the receipt names, and nothing is sent to us.',
      ),
      visual(
        'live-replay',
        'A live replay of sample S5',
        `A button that replays the live payment receipt in your browser, against a Concordium node, and then lists its checks. The recorded replay has ${f.n.liveChecks} checks: ${f.n.liveChecksPass} pass and ${f.n.liveChecksSkip} skip. If the node does not answer, the page says so and says that this is not a finding about the receipt.`,
      ),
      h2('Verify your own'),
      ol(
        'Open **Verify a receipt** in the app’s bar, at /app/verify.',
        `Paste a receipt, or a dispute bundle, as JSON; or load a file; or pick one of the ${f.n.samples} samples, which are real files from the repository’s evidence.`,
        'Or open a receipt by its id: `/app/verify?receipt=<id>` (the id is 64 hex characters) loads it through the site’s own forwarder from the service that holds it, checks that the body’s id is the one asked for, and replays it. Only a receipt the service keeps and serves by id can be opened this way.',
        'Press the replay button. The page reads the chain itself, makes every read the receipt recorded again, derives the verdict again, and lists every check.',
      ),
      p(
        'Nothing you paste leaves your browser. The only calls are to the public Concordium node (directly, or through this site’s relay if the node does not answer a browser) and, for a receipt with a settlement, to a Base Sepolia node.',
      ),
      h2('What a result means'),
      ul(
        '**PASS**: the check was made and matched.',
        '**FAIL**: the check was made and did not match, or the receipt is not in the form its version requires. A failure that is only the node not answering is told apart from a real difference, and the page says which.',
        '**WARN**: the check was made, found something worth knowing, and does not fail the replay. The common one is `recorder.accountable`: the key that signed the receipt is not itself a registered agent.',
        '**SKIP**: the check could not be made or does not apply, for example `settlement` when the receipt names none.',
      ),
      p(
        'Under every warning and skip the verifier writes a plain line. This is the whole list, as the verifier has it:',
      ),
      visual('check-table', 'Every warning and skip, explained', checkNotesMarkdown()),
      h2('Offline, and on the command line'),
      p(
        'The id of a receipt and its recorder’s signature need no node at all. The command line verifier does both, and replays against the chain: see [Command line verifier](/docs/command-line-verifier). The [Receipt format](/docs/receipt-format-v2) page says exactly what each check recomputes.',
      ),
      source(
        'apps/web/src/components/app/VerifierApp.tsx',
        'apps/web/src/lib/app/check-notes.ts',
        'packages/core/src/replay-v2.ts',
      ),
    ],
  };

  const refusals: Page = {
    slug: 'refusals-explained',
    group: 'user',
    title: 'Refusals explained',
    summary: `Every refusal and error code a visitor can meet, ${f.n.refusalCodes} in all, with what it means and what to do. The table is generated from the app’s own, so the page and the app cannot disagree.`,
    blocks: [
      h2('How the codes look'),
      p(
        'The service answers with a short code. The gate’s abort reasons come with a prefix: `aa_not_accountable:<reason>` for a refusal, `aa_throttled:<detail>` for a throttle and `aa_unavailable:<what>` for a gate that could not decide. The app explains the reason inside the prefix, so `aa_not_accountable:key_bound_no_active_agent` is explained as `key_bound_no_active_agent`.',
      ),
      callout(
        'proof',
        'A refusal can be the right answer',
        'In the last step of the app, a refusal for `key_bound_no_active_agent` is what the step is for: the owner ended the agent, and the seller noticed. The app shows it as a result, not as an error.',
      ),
      h2('Every code'),
      visual('refusal-table', 'Every refusal and error code, by where you meet it', refusalsMarkdown()),
      source(
        'apps/web/src/lib/app/refusals.ts',
        'apps/demo/src/seller.ts',
        'apps/demo/src/public/sponsor.ts',
        'packages/gate/src/gate.ts',
      ),
    ],
  };

  const safety: Page = {
    slug: 'safety-and-limits',
    group: 'user',
    title: 'Safety and limits',
    summary:
      'What is on testnet, what is sponsored and capped, what the service keeps, what the relay does, and what a receipt cannot tell you.',
    blocks: [
      h2('What is real, and what is test'),
      ul(
        `The registries and the owner’s account are on **Concordium testnet**, and payments are on **Base Sepolia**, in test USDC. ${MAINNET_SENTENCE}`,
        'The testnet identity provider checks no document and takes made-up attributes. On testnet, “identity-backed owner” says nothing about a real person, and every demo party shares one identity.',
        'The demo seller and the public service are a demonstration of the system, not a payment service.',
      ),
      h2('What is sponsored, and what is capped'),
      p(
        'The sponsor pays the Concordium fees of the calls an owner needs and nothing else. It co-signs only these calls, each with a cap on the execution energy it may be signed with, on the two trusted registries, with no CCD attached, expiring within a short time:',
      ),
      table(
        ['Call', 'Registry', 'Most energy it may be signed with'],
        f.sponsoredCallList.map((c) => [
          `\`${c.name}\``,
          c.registry === 'keyRegistry' ? 'CIS-8 key registry' : 'CIS-8004 agent registry',
          fmt(c.maxEnergy),
        ]),
        'The calls the sponsor co-signs',
      ),
      table(
        ['Limit', 'Value'],
        [
          ['Requests a minute, per client address', String(f.n.reqClientPerMinute)],
          ['Requests a minute, per account', String(f.n.reqAccountPerMinute)],
          [
            'Sponsored transactions in a rolling day, per account',
            `${f.n.sponsoredAccountPerDay} (default in the code)`,
          ],
          [
            'Sponsored transactions in a rolling day, per client address',
            `${f.n.sponsoredClientPerDay} (default in the code)`,
          ],
          [
            'Sponsored transactions in a rolling day, in all',
            `${f.n.sponsoredGlobalPerDay} (default in the code)`,
          ],
          ['Daily sponsor budget', `${fmt(f.n.sponsorDailyCcd)} CCD`],
          ['Daily gas budget on Base Sepolia', `${f.gasDailyEth} ETH`],
          ['Largest payment the facilitator settles', `${price} USDC, to the seller’s address only`],
          ['Lifetime of a sponsor request', `${f.n.challengeTtl} seconds, single use`],
          ['Longest validity of a sponsored transaction', `${f.n.maxOwnerExpiry} seconds`],
        ],
        'The public service’s limits',
      ),
      p(
        'The three daily limits are defaults. A deployment sets its own with environment variables, so the values the running service uses are read from it, not written here:',
      ),
      visual(
        'live-limits',
        'The daily limits the running service reports',
        'The running service reports its own daily limits in `limits.sponsoredPerDay` of `GET /sponsor/info`; the table above gives the defaults in the code.',
      ),
      p(
        'When a limit is reached the app says so with the code and a next step: see [Refusals explained](/docs/refusals-explained).',
      ),
      h2('What the service keeps'),
      ul(
        'A state file with the open sponsor requests, the rolling counts, the daily budgets and the open fee reservations. It holds no secret: addresses, hashes, counts and amounts.',
        'The seller’s receipts, append only, and a log of their ids and hashes (never a receipt body) that can be anchored on Concordium.',
        'No owner key, no agent key and no seed: your keys stay in your wallets. The service never has them.',
        'Its log lines are scalar fields with no secret in them; the seller’s request log has paths only, with no query strings and no headers.',
      ),
      h2('What the relay does'),
      p(
        `The browser reads Concordium directly. When the public node answers without the headers a browser needs, a read fails, and the page asks this site’s relay instead. The relay passes only read-only gRPC-web calls, ${f.n.relayMethods} methods, none of them a stream, from this site’s own pages, to the same public node; it does not choose the node or accept another host. It limits each client to a burst of ${f.n.relayBurst} calls and ${f.n.relayRate} a second after that. That limit lives in the memory of one server instance, so it is best effort: another instance has its own count. The page pins the testnet genesis hash, so a relay cannot make it read another chain.`,
      ),
      h2('What a receipt cannot tell you'),
      ul(
        'A receipt is not proof of payment; settlement is a separate, unsigned addendum.',
        'A replay shows that a receipt is consistent with the registries it names, not that those are the right registries.',
        'A stolen key is accepted as the agent until its owner revokes the agent and the revocation is read.',
        'A node’s answers are not signed: a receipt records what a node said.',
        'An owner mandate limits what a gate accepts, and only a gate that runs it.',
        'An anchored log shows the entries up to each anchor existed in that order by that block. It does not show that nothing was left out.',
      ),
      callout(
        'limit',
        'The honest gaps',
        `The threat model lists its own limits: the full list is in section 5 of [the threat model](/docs/threat-model), and that page summarizes it. The tests behind it cover what they cover: they run offline, over recorded reads. The last full run recorded has ${fmt(f.n.tests)} tests.`,
      ),
      h2('Questions people ask'),
      ...FAQ.flatMap((q) => [h3(q.q), p(q.a)]),
      source(
        'spec/threat-model.md',
        'apps/demo/src/public/sponsor.ts',
        'apps/demo/src/public/config.ts',
        'apps/web/src/lib/node-relay.ts',
      ),
    ],
  };

  const glossary: Page = {
    slug: 'glossary',
    group: 'user',
    title: 'Glossary',
    summary: 'The terms of the site and the docs, in the repository’s own words.',
    blocks: [
      h2('Payments'),
      table(
        ['Term', 'What it means here'],
        [
          [
            '**x402**',
            'A protocol for paying for an HTTP resource: the server answers 402 with what it wants, and the client retries with a signed payment. The payment carries an address and a signature.',
          ],
          [
            '**EIP-3009**',
            'A token standard’s authorization to move funds: the payer signs a `transferWithAuthorization`, and someone else submits it. The demo’s payments are USDC authorizations.',
          ],
        ],
        'Payment terms',
      ),
      h2('Registries and identity'),
      table(
        ['Term', 'What it means here'],
        [
          [
            '**CIS-8**',
            'The key registry on Concordium: it names which account owns an EVM key, under a namespace, and whether the binding is active.',
          ],
          [
            '**CIS-8004**',
            'The agent registry on Concordium: it registers agents, points them at a key, and records whether they are active or revoked.',
          ],
          [
            '**Owner**',
            'The Concordium account that binds a key and registers an agent. It is who stands behind a payment.',
          ],
          ['**Agent**', 'An entry in the agent registry, owned by an account, that points at a key.'],
          [
            '**Binding proof**',
            'A signature, by the agent’s key, over bytes that name the owner’s account, the registry, the chain and the namespace. Only the named account can submit it. It is permanent consent for that account.',
          ],
          [
            '**Namespace (CAIP-2)**',
            `The chain a key is bound under, written \`eip155:<chain id>\`. New bindings use \`eip155:84532\` (Base Sepolia); the older bare \`eip155\` is still read. Two namespaces are two independent keys in the registry.`,
          ],
          [
            '**Finalized block**',
            'A Concordium block that cannot be reverted. Every verdict is read from one, and the receipt names it.',
          ],
        ],
        'Registry terms',
      ),
      h2('Receipts and replay'),
      table(
        ['Term', 'What it means here'],
        [
          [
            '**Gate**',
            'The seller-side check that sits in front of a paid x402 route: it resolves the payer’s key, accepts or refuses, and writes a receipt.',
          ],
          [
            '**Receipt**',
            'The record of one verdict: the payment, the registry reads, the decision, and the block. Its id is the SHA-256 of its canonical body.',
          ],
          [
            '**Recorder**',
            'The key that signs receipts. It is the seller’s, and it is separate from the key that receives payments.',
          ],
          [
            '**Replay**',
            'Re-reading the chain at the receipt’s block, comparing every read byte for byte, and deriving the verdict again.',
          ],
          [
            '**Settlement addendum**',
            'The transaction that settled a payment, attached to a receipt after the fact, outside the signed body.',
          ],
        ],
        'Receipt terms',
      ),
      h2('Services, limits and proofs'),
      table(
        ['Term', 'What it means here'],
        [
          [
            '**Facilitator**',
            'The service that checks a payment with the token contract and submits the transfer, and pays the gas.',
          ],
          [
            '**Sponsor**',
            'The account that pays the Concordium fees of an owner’s registry calls, within limits.',
          ],
          [
            '**Mandate**',
            'Limits an owner writes into its agent (network, asset, an amount, payees, an expiry), which a gate that runs mandates enforces.',
          ],
          [
            '**Attestation**',
            'A zero-knowledge proof of facts about an owner’s Concordium identity, anchored by hash on the agent token. It is not a verified human.',
          ],
          [
            '**Relay**',
            'This site’s same-origin pass-through to the public Concordium node for read-only calls.',
          ],
        ],
        'Terms',
      ),
      source('README.md', 'spec/threat-model.md', 'packages/core/src/namespaces.ts'),
    ],
  };

  return [introduction, howItWorks, tryIt, readingReceipt, verifying, refusals, safety, glossary];
}
