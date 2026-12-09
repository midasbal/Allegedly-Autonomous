// Every reason the service, the forwarding, the facilitator, the gate or the payee check can give, in plain English, with what to
// do next. A test (apps/web/test/refusals.test.ts) reads the reason codes out of the backend's own sources and out of core's
// lists, and fails if one has no message here, so a new code cannot ship unexplained. No SDK is imported: this file is used by the
// first screen of the app.

export interface Message {
  /** What happened, in a sentence. */
  title: string;
  /** What the visitor can do. */
  next: string;
}

const m = (title: string, next: string): Message => ({ title, next });

/** The website's own forwarding, and what any call can meet. */
const TRANSPORT: Record<string, Message> = {
  proxy_unauthorized: m(
    'The service did not accept this site’s request.',
    'This is a setup problem on our side, not yours. Try again later.',
  ),
  not_found: m('That call is not one this site makes.', 'Reload the page. If it keeps happening, tell us.'),
  not_configured: m(
    'This site is not connected to its service yet.',
    'This is a setup problem on our side. Try again later.',
  ),
  backend_unreachable: m(
    'The service could not be reached.',
    'Wait a minute and try again. Nothing was sent to the chain.',
  ),
  backend_timeout: m(
    'The service took too long to answer.',
    'Wait a minute and check the step before trying again: it may have gone through.',
  ),
  body_too_large: m('That request was too large.', 'Reload the page and try again.'),
  content_type_must_be_json: m(
    'That request was not in the form the service takes.',
    'Reload the page and try again.',
  ),
  bad_json: m('That request could not be read.', 'Reload the page and try again.'),
  malformed_request: m(
    'That request was not in the form the service takes.',
    'Reload the page and try again.',
  ),
  internal_error: m(
    'The service hit an error of its own.',
    'Wait a minute and try again. Nothing was spent if it says it refused.',
  ),
  chain_unavailable: m('The service could not read the chain just now.', 'Wait a minute and try again.'),
};

/** The sponsor: the transaction, the proof of the account, the limits and the budget. */
const SPONSOR: Record<string, Message> = {
  malformed_transaction: m(
    'The transaction built in the page was not in the form the sponsor takes.',
    'Reload and try the step again. If it repeats, tell us.',
  ),
  revoke_claim_missing: m('The revoke did not say which agent it was for.', 'Reload and try the step again.'),
  signature_malformed: m(
    'The wallet’s signature was not in the form expected.',
    'Try the step again. If it repeats, your wallet version may differ from the one we tested.',
  ),
  sponsor_not_fee_payer: m(
    'The transaction did not name our sponsor as the fee payer.',
    'Reload and try again: the sponsor’s address may have changed.',
  ),
  sponsor_signatures_not_one: m(
    'The transaction declared the wrong number of sponsor signatures.',
    'Reload and try again.',
  ),
  sender_is_sponsor: m(
    'Your account is the sponsor’s account.',
    'Use a different Concordium account in your wallet.',
  ),
  amount_not_zero: m(
    'The transaction carried CCD, which the sponsor never pays for.',
    'Reload and try again.',
  ),
  contract_not_trusted: m(
    'The transaction named a contract the sponsor does not serve.',
    'Reload and try again.',
  ),
  entrypoint_not_allowed: m(
    'The sponsor does not pay for that call.',
    'It pays for binding a key, registering an agent, setting a wallet or mandate, and revoking your own agent.',
  ),
  metadata_key_not_allowed: m(
    'The sponsor does not pay for writing that metadata.',
    'It only pays for an owner mandate or attestation.',
  ),
  parameter_malformed: m(
    'The call’s parameters were not in the form the registry reads.',
    'Reload and try again.',
  ),
  energy_too_high: m(
    'The transaction was signed for more energy than the sponsor allows for that call.',
    'Reload and try again: the page signs for about twice what a dry run used.',
  ),
  expired: m(
    'The transaction had already expired.',
    'Your device’s clock may be off. Check it, then try the step again.',
  ),
  expiry_too_far: m(
    'The transaction was valid for longer than the sponsor allows.',
    'Check your device’s clock, then try the step again.',
  ),
  account_mismatch: m(
    'The wallet account is not the account the transaction is from.',
    'Select the account you connected with in your Concordium wallet, then try again.',
  ),
  challenge_unknown: m(
    'The sponsor did not recognise that request.',
    'Start the step again to get a fresh one.',
  ),
  challenge_expired: m(
    'The sponsor’s request expired before it was signed.',
    'It lasts two minutes. Start the step again and sign promptly.',
  ),
  challenge_used: m('That request was already used.', 'Start the step again to get a fresh one.'),
  challenge_mismatch: m('The signed request was for a different transaction.', 'Start the step again.'),
  signature_invalid: m(
    'The sponsor could not verify that the account signed the request.',
    'Make sure the wallet account you signed with is the one you connected, then start the step again.',
  ),
  account_unknown: m(
    'The chain does not know that account.',
    'Use an account that exists on Concordium testnet (the wallet must be on testnet).',
  ),
  module_untrusted: m(
    'A registry is running code the sponsor does not trust.',
    'Nothing was spent. This is a problem on our side or the chain’s: tell us.',
  ),
  revoke_parameter_mismatch: m(
    'The revoke did not match the agent it claimed to be for.',
    'Reload and try again.',
  ),
  agent_unknown: m('There is no such agent.', 'Check the agent token, or start over.'),
  not_agent_owner: m(
    'That agent belongs to another account.',
    'Only an agent’s owner can revoke it. Use the account that registered it.',
  ),
  agent_not_active: m(
    'That agent is not active.',
    'It may already be revoked. Check the step before this one.',
  ),
  rate_limited_client: m(
    'Too many requests from your connection this minute.',
    'Wait a minute and try again.',
  ),
  rate_limited_account_minute: m(
    'Too many requests for this account this minute.',
    'Wait a minute and try again.',
  ),
  rate_limited_account: m(
    'This account has used its daily allowance of sponsored transactions.',
    'The sponsor pays for a limited number a day for each account. Try again tomorrow.',
  ),
  rate_limited_client_daily: m(
    'Your connection has used its daily allowance of sponsored transactions.',
    'Try again tomorrow.',
  ),
  rate_limited_global: m(
    'The sponsor has reached its limit for the day.',
    'It is a testnet demo with a daily cap. Try again tomorrow.',
  ),
  challenges_busy: m('The sponsor is busy with other visitors.', 'Wait a minute and try again.'),
  fee_unknown: m(
    'The sponsor could not work out what the transaction would cost.',
    'Wait a minute and try again.',
  ),
  budget_exhausted: m(
    'The sponsor’s budget for today is spent.',
    'It is a testnet demo with a daily budget. Nothing was charged to you. Try again tomorrow.',
  ),
  would_fail: m(
    'The chain says that call would fail.',
    'The sponsor did not sign it, so nothing was spent. Check the step before this one (for example the key may already be bound).',
  ),
  reservation_unknown: m(
    'The sponsor has no record of that transaction.',
    'It may have expired. The step may still have worked: check the explorer link.',
  ),
  report_mismatch: m(
    'The transaction reported is not one the sponsor paid for.',
    'Check that you approved the transaction in the right account.',
  ),
};

/** The facilitator and the seller's edge. */
const PAYMENT: Record<string, Message> = {
  gas_budget_exhausted: m(
    'The facilitator’s gas budget for today is spent.',
    'It pays the gas of the settlement. Your payment was not made. Try again tomorrow.',
  ),
  sponsor_budget_exhausted: m(
    'The sponsor’s budget for today is spent.',
    'Your payment was not made. Try again tomorrow.',
  ),
  amount_not_served: m('The facilitator does not settle that amount.', 'This demo only takes 0.001 USDC.'),
  recipient_not_served: m(
    'The facilitator does not settle payments to that address.',
    'This demo only settles payments to its own seller.',
  ),
  network_not_served: m(
    'The facilitator does not serve that network.',
    'This demo takes payments on Base Sepolia only.',
  ),
  throttled: m('Too many payments at once.', 'Wait a few seconds and try again.'),
  busy: m('The facilitator is busy.', 'Wait a few seconds and try again.'),
};

/** The gate's verdict reasons (what a refusal receipt records). */
const VERDICT: Record<string, Message> = {
  accountable: m(
    'Accountable: an active agent with the same owner stands behind this key.',
    'Nothing to do.',
  ),
  precheck_failed: m(
    'The payment was refused before anyone looked at the key.',
    'The payment did not meet the seller’s terms (amount, network or asset). Start the payment again.',
  ),
  unsupported_signature: m(
    'This kind of signature cannot be resolved.',
    'Only ordinary wallet keys work: smart-contract wallets and Permit2 are refused.',
  ),
  signature_mismatch: m('The payment’s signature did not match what it claimed.', 'Start the payment again.'),
  key_not_bound: m('No owner is recorded for this key.', 'Bind the key to your account first (step c).'),
  key_revoked: m('The binding of this key was revoked.', 'Bind the key again, or use another key.'),
  key_bound_no_active_agent: m(
    'The key is bound, but no active agent stands behind it.',
    'Register an agent for the key, or the agent was revoked: that is the refusal you came to see.',
  ),
  owner_mismatch: m(
    'The key’s owner and the agent’s owner are different accounts.',
    'Register the agent from the same account that bound the key.',
  ),
  pin_mismatch: m(
    'The seller has seen this key before under a different owner.',
    'The seller trusts the first owner it saw. Use a new key.',
  ),
  chain_read_failed: m(
    'The seller could not read the chain, so it refused to guess.',
    'Wait a minute and try again.',
  ),
  rate_limited: m('The seller is limiting requests from you.', 'Wait a minute and try again.'),
  binding_conflict: m(
    'The key is bound to two different owners in different places, so the seller refused.',
    'Someone bound this key to another account. Use a new key.',
  ),
  mandate_violation: m(
    'The payment was outside what the agent’s owner allowed.',
    'The owner’s mandate limits amount, payee or asset.',
  ),
  mandate_required: m(
    'The seller requires an owner mandate and this agent has none.',
    'Not needed in this demo.',
  ),
  attestation_required: m(
    'The seller requires an owner attestation and none was given.',
    'Not needed in this demo.',
  ),
  attestation_invalid: m('The owner attestation did not check out.', 'Not needed in this demo.'),
  token_claim_missing: m(
    'The payment did not name an agent.',
    'Native Concordium payments need an agent token. Not used in this demo.',
  ),
  wallet_mismatch: m('The paying account is not the agent’s registered wallet.', 'Not used in this demo.'),
  token_invalid: m(
    'The token in the payment is not a valid amount for that token.',
    'Not used in this demo.',
  ),
};

/** The payee check (who stands behind the address we are about to pay). */
const PAYEE: Record<string, Message> = {
  payee_not_advertised: m(
    'The seller does not say who stands behind its address.',
    'You can still pay, but nobody has vouched for the address.',
  ),
  payee_rail_not_advertised: m(
    'The seller names a payee for another rail, not this one.',
    'You can still pay, but nobody has vouched for this address.',
  ),
  payee_namespace_mismatch: m('The seller’s claim is about another network.', 'Do not pay on this claim.'),
  payee_key_mismatch: m(
    'The key the seller names does not belong to the address it asks to be paid at.',
    'Do not pay: the claim does not hold together.',
  ),
  payee_token_mismatch: m(
    'The agent the seller names is not the one on chain for that key.',
    'Do not pay: the claim does not hold together.',
  ),
  payee_other_network: m('The claim is about a different Concordium network.', 'Do not pay on this claim.'),
};

/** The seller's own edge: bad requests to its endpoints, its own limits, and what the gate says when it cannot decide. */
const SELLER: Record<string, Message> = {
  method_not_allowed: m(
    'That call used a method the service does not take.',
    'Reload the page and try again.',
  ),
  payment_header_too_large: m(
    'The payment header was too large.',
    'Start the payment again. If it repeats, tell us.',
  ),
  facilitator_unavailable: m(
    'The seller could not reach its payment facilitator.',
    'Nothing was charged. Wait a few seconds and try again.',
  ),
  response_too_large: m(
    'The answer was larger than this page accepts.',
    'Nothing was charged. Reload and try again.',
  ),
  bad_request: m('That request was not in the form the service takes.', 'Reload the page and try again.'),
  bad_cursor: m('That page of the receipt list does not exist.', 'Go back to the first page of the list.'),
  bad_from: m(
    'That starting point in the receipt list is not valid.',
    'Go back to the first page of the list.',
  ),
  bad_id: m(
    'That is not a receipt id.',
    'A receipt id is 64 characters of 0 to 9 and a to f. Check it and try again.',
  ),
  bad_token: m(
    'That is not an agent token.',
    'An agent token is 16 characters of 0 to 9 and a to f. Check it and try again.',
  ),
  not_json: m('That was not valid JSON.', 'Check what you pasted and try again.'),
  not_a_presentation: m(
    'That is not a credential presentation.',
    'Paste the presentation exactly as the wallet produced it.',
  ),
  no_anchor: m(
    'No attestation is anchored on chain for that agent.',
    'Anchor the presentation’s hash on chain first. Not needed in this demo.',
  ),
  anchor_mismatch: m(
    'The presentation does not match the one anchored on chain.',
    'Use the presentation whose hash was anchored. Not needed in this demo.',
  ),
  store_full: m('The service cannot keep more of these right now.', 'Try again later.'),
  unauthorized: m(
    'The service did not accept the credentials of that call.',
    'This is a setup problem on our side, not yours. Try again later.',
  ),
  refused: m('The service refused that call.', 'The reason it gave is shown with this message.'),
  payee_refused: m(
    'The agent would not pay that address, because nobody stands behind it.',
    'The payee check failed, so nothing was paid.',
  ),
  preflight_refused: m(
    'The agent would not pay, because the seller would refuse it.',
    'The agent asked the gate first and was told no, so nothing was paid.',
  ),
  sponsor_fee_unknown: m(
    'The sponsor could not tell what the payment cost.',
    'Nothing more is charged to you. Try again in a minute.',
  ),
  unavailable_internal: m(
    'The seller could not check the payer just now, so it did not accept the payment.',
    'Nothing was charged. Wait a minute and try again.',
  ),
  unavailable_requirements: m(
    'The seller’s payment terms were not usable.',
    'This is a problem on our side. Nothing was charged. Try again later.',
  ),
  unavailable_store: m(
    'The seller could not record a receipt, so it did not take the payment.',
    'Nothing was charged. Wait a minute and try again.',
  ),
  unavailable_state: m(
    'The seller could not keep the state of the check, so it did not take the payment.',
    'Nothing was charged. Start the payment again.',
  ),
  unavailable_pins: m(
    'The seller could not record the key it saw, so it did not take the payment.',
    'Nothing was charged. Wait a minute and try again.',
  ),
  unavailable_no_verify_record: m(
    'The seller had no record of checking this payment, so it did not settle it.',
    'Nothing was charged. Start the payment again.',
  ),
  throttled_client: m('The seller is limiting requests from you.', 'Wait a minute and try again.'),
  throttled_capacity: m('The seller is busy.', 'Wait a few seconds and try again.'),
  throttled_payer: m('This key has paid too often just now.', 'Wait a minute and try again.'),
};

/** What the page itself meets: the wallets and the network. */
export const APP: Record<string, Message> = {
  concordium_wallet_missing: m(
    'The Concordium Browser Wallet is not installed in this browser.',
    'Install it from the Chrome or Firefox store, create a testnet account, then reload.',
  ),
  concordium_wallet_locked: m(
    'The Concordium wallet is locked or has no account to share.',
    'Open the wallet, unlock it, and allow this site to see an account.',
  ),
  concordium_no_account: m(
    'The Concordium wallet did not give an account.',
    'Open the wallet, create or select a testnet account, and allow this site.',
  ),
  concordium_wrong_network: m(
    'The Concordium wallet is not on testnet.',
    'Switch the wallet to Concordium testnet (the network menu in the wallet), then try again.',
  ),
  concordium_method_missing: m(
    'This version of the Concordium wallet lacks a function the app needs.',
    'Update the wallet to the latest version.',
  ),
  wallet_send_failed: m(
    'The Concordium wallet could not send the transaction.',
    'The short detail below is the wallet’s own wording. Check that the wallet is unlocked and on testnet with this account, then start the step again; nothing was charged to you.',
  ),
  concordium_multisig: m(
    'This account needs more than one key to sign.',
    'The app supports accounts that sign with one key. Use another testnet account.',
  ),
  metamask_missing: m(
    'MetaMask is not installed in this browser.',
    'Install MetaMask, create an account, then reload.',
  ),
  metamask_no_account: m(
    'MetaMask did not give an account.',
    'Unlock MetaMask and allow this site to see an account.',
  ),
  metamask_wrong_network: m(
    'MetaMask is not on Base Sepolia.',
    'Press switch network. MetaMask will offer to add Base Sepolia if it does not know it.',
  ),
  metamask_unauthorized: m(
    'MetaMask has not given this site permission for this account on this network.',
    'MetaMask grants a site access per account and per network. In MetaMask, open the connected sites for this site, disconnect it, reload this page and connect again with the account you want to use on Base Sepolia. Then press the step again.',
  ),
  metamask_request_failed: m(
    'MetaMask could not complete the request.',
    'MetaMask’s own wording is shown below. Unlock MetaMask, check that it is on Base Sepolia with the account you connected, then press the step again.',
  ),
  wallet_sign_failed: m(
    'The Concordium wallet could not sign the request.',
    'The wallet’s own wording is shown below. Check that the wallet is unlocked and on testnet with the account you connected, then press the step again.',
  ),
  user_rejected: m(
    'You declined in the wallet.',
    'Nothing was sent. Press the step again when you are ready.',
  ),
  node_unreachable: m(
    'The Concordium node could not be reached from your browser.',
    'Check your connection and try again. The app reads the chain directly, not through our service.',
  ),
  base_unreachable: m(
    'Base Sepolia could not be reached from your browser.',
    'Check your connection and try again.',
  ),
  usdc_short: m(
    'This account holds less than 0.001 USDC on Base Sepolia.',
    'Get free testnet USDC from Circle’s faucet (faucet.circle.com, choose Base Sepolia and USDC), then press the step again.',
  ),
  transaction_failed_on_chain: m(
    'The transaction was included in a block and failed.',
    'The fee was paid by the sponsor. Check the explorer link for the reason, then start the step again.',
  ),
  finalization_timeout: m(
    'The transaction has not finalized yet.',
    'Concordium usually finalizes in about ten seconds. Check the explorer link for its state. Do not press the step again until it has finalized or its ten minutes have run out; the page does not keep waiting for it.',
  ),
  receipt_unavailable: m(
    'The receipt could not be fetched by its id.',
    'The seller may keep only some receipts. The payment result above is still what the seller said.',
  ),
  page_error: m(
    'This page hit an unexpected error.',
    'Reload the page and press the step again; your progress is kept. If it repeats, the short detail below is worth reporting.',
  ),
  replay_failed: m(
    'The replay could not complete.',
    'Check the checks listed below; a failed check is a finding, not a bug in the page.',
  ),
};

const ALL: Record<string, Message> = {
  ...TRANSPORT,
  ...SPONSOR,
  ...PAYMENT,
  ...VERDICT,
  ...PAYEE,
  ...SELLER,
  ...APP,
};

export const KNOWN_REASONS: readonly string[] = Object.keys(ALL);

/**
 * The same messages by where a visitor meets them, for the docs' page of refusals (generated from this file, so the page and the app
 * cannot disagree). A code is listed once, in the first group that has it.
 */
export const REFUSAL_GROUPS: readonly {
  id: string;
  title: string;
  summary: string;
  codes: readonly string[];
}[] = (
  [
    [
      'transport',
      'The website and the service',
      'What any call can meet on its way: the site’s forwarding and the service’s own edge.',
      TRANSPORT,
    ],
    [
      'sponsor',
      'The sponsor',
      'The transaction you build, the proof that you are its sender, the limits and the budget.',
      SPONSOR,
    ],
    [
      'payment',
      'The facilitator and the seller’s edge',
      'The payment itself: what the facilitator will settle and the seller’s throttles.',
      PAYMENT,
    ],
    [
      'verdict',
      'The gate’s verdicts',
      'The reasons a receipt records for a refusal, and the accepted verdict.',
      VERDICT,
    ],
    ['payee', 'The payee check', 'Who stands behind the address you are about to pay.', PAYEE],
    [
      'seller',
      'The seller’s other answers',
      'Bad requests to its endpoints, and what the gate says when it cannot decide.',
      SELLER,
    ],
    [
      'app',
      'Your wallets and the page',
      'What the page itself meets: the wallets, the networks, the chain and the replay.',
      APP,
    ],
  ] as const
).reduce<{ id: string; title: string; summary: string; codes: readonly string[] }[]>(
  (groups, [id, title, summary, table]) => {
    const seen = new Set(groups.flatMap((g) => g.codes));
    groups.push({ id, title, summary, codes: Object.keys(table).filter((c) => !seen.has(c)) });
    return groups;
  },
  [],
);

/**
 * The key of the message for a code as the service sends it. The gate's abort reasons carry a family and a detail:
 * "aa_not_accountable:key_bound_no_active_agent", "aa_not_accountable:chain_read_failed:crosscheck", "aa_throttled:client",
 * "aa_unavailable:store"; the agent's payee check says "payee_not_accountable:<reason>". The message is the one of the
 * reason inside; the detail after it is for the receipt. Null when nothing here explains the code.
 */
export function reasonKey(code: string): string | null {
  if (ALL[code] !== undefined) return code;
  const family =
    /^(aa_not_accountable|payee_not_accountable|aa_throttled|aa_unavailable):([a-z_0-9]+)(?::.*)?$/.exec(
      code,
    );
  if (family === null) return null;
  const [, prefix, inner] = family;
  const key =
    prefix === 'aa_throttled'
      ? `throttled_${inner}`
      : prefix === 'aa_unavailable'
        ? `unavailable_${inner}`
        : inner;
  return key !== undefined && ALL[key] !== undefined ? key : null;
}

/**
 * The live number behind a daily-limit refusal, as a sentence, or null. The limits are the deployment's own (the service reports
 * them in GET /sponsor/info), so no message above carries a number: this one is added only when the service has told the page.
 */
export function liveLimitNote(
  reason: string | undefined,
  limits: { account: number; client: number; global: number } | null | undefined,
): string | null {
  if (reason === undefined || !limits) return null;
  switch (reasonKey(reason)) {
    case 'rate_limited_account':
      return `The sponsor allows ${limits.account} a day for each account.`;
    case 'rate_limited_client_daily':
      return `The sponsor allows ${limits.client} a day for each connection.`;
    case 'rate_limited_global':
      return `The sponsor allows ${limits.global} a day in all.`;
    default:
      return null;
  }
}

/** The message for a reason code; a code that is truly unknown is shown as itself, honestly. */
export function messageFor(reason: string | undefined): Message {
  if (reason === undefined) return m('Something went wrong.', 'Try the step again.');
  const key = reasonKey(reason);
  return (
    (key === null ? undefined : ALL[key]) ??
    m(
      `The service refused this with the code “${reason}”, which this page has no explanation for.`,
      'Try again, and tell us the code if it repeats.',
    )
  );
}
