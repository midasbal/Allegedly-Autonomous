// A plain sentence for every check of a replay or of a bundle that can end as a warning or as a skip. The technical line of the
// check stays as the verifier wrote it; this is the line under it, for a reader who does not know what "key_not_bound" is. A pass
// or a fail has none: a pass needs no excuse and a fail is a finding the technical line already states.
//
// The test (test/check-notes.test.ts) reads the warn and skip sites out of the core sources and fails if one has no note here, so
// a new warning cannot ship unexplained. No SDK is imported: this file is used by the first screen of the app.

export type NotedResult = 'warn' | 'skip';

interface Note {
  /** the name of the check */
  name: RegExp;
  result: NotedResult;
  /** a pattern of the technical line, for a check that has several reasons; absent: any reason */
  detail?: RegExp;
  /** how the reason reads in the docs' table, for a rule with a pattern, or "otherwise" for the one that follows the specific ones */
  when?: string;
  /** how the check's name reads in the docs' table, when its pattern is not a plain name */
  label?: string;
  note: string;
}

const NOTES: readonly Note[] = [
  // ---- the recorder: who signed the receipt, and whether anybody stands behind that key ----
  {
    name: /^recorder\.accountable$/,
    result: 'warn',
    detail: /key_not_bound/,
    when: 'the key was not bound (key_not_bound)',
    note: 'Signed by a recorder key that had no registered owner at that block. The chain reads still check out, but nobody stands behind the signature.',
  },
  {
    name: /^recorder\.accountable$/,
    result: 'warn',
    detail: /key_revoked/,
    when: 'the key’s binding was revoked (key_revoked)',
    note: 'The recorder key had an owner once, but its binding was revoked at that block. The chain reads still check out, but nobody stands behind the signature.',
  },
  {
    name: /^recorder\.accountable$/,
    result: 'warn',
    detail: /key_bound_no_active_agent/,
    when: 'the key is bound but no agent is active (key_bound_no_active_agent)',
    note: 'The recorder key has an owner, but no active agent stands behind it at that block. The chain reads still check out, but the signature is not backed by an agent.',
  },
  {
    name: /^recorder\.accountable$/,
    result: 'warn',
    detail: /not an accountable agent/,
    when: 'the key was not an accountable agent, for another reason',
    note: 'The key that signed this receipt was not an accountable agent at that block. The chain reads still check out, but nobody stands behind the signature.',
  },
  {
    name: /^recorder\.accountable$/,
    result: 'warn',
    detail: /do(es)? not trust/,
    when: 'the receipt names registries the verifier does not trust',
    note: 'The receipt reads registries this verifier does not know, so it did not look up who stands behind the recorder’s key.',
  },
  {
    name: /^recorder\.accountable$/,
    result: 'warn',
    when: 'otherwise',
    note: 'The recorder’s key could not be tied to an owner, so nobody is shown to stand behind the signature. The chain reads are checked on their own.',
  },
  {
    name: /^recorder\.accountable$/,
    result: 'skip',
    note: 'There was no signature to trace to an owner, so this check did not run. The other checks are not affected.',
  },
  {
    name: /^recorder\.signature$/,
    result: 'skip',
    note: 'This receipt carries no signature from its recorder, so it is only as good as the copy you were handed. The chain reads can still be checked.',
  },

  // ---- the chain reads ----
  {
    name: /^chain$/,
    result: 'skip',
    detail: /refused before any chain read|throttled/,
    when: 'the seller refused or throttled the request before any chain read',
    note: 'The seller refused or limited this request before it looked at the chain, so there are no chain reads to replay. The refusal itself is the seller’s decision.',
  },
  {
    name: /^chain$/,
    result: 'skip',
    when: 'the receipt records a chain read failure',
    note: 'The seller could not read the chain when it made this receipt, so there are no reads to replay.',
  },
  {
    name: /^chain\.registry$/,
    result: 'warn',
    note: 'The receipt reads registry contracts other than the ones this verifier trusts. The reads were still replayed, but they say nothing about the registries of this demo.',
  },
  {
    name: /^chain\.nodes$/,
    result: 'skip',
    note: 'This only lists which nodes the reads came from. It is not used for the verdict, so a skip here means nothing is wrong.',
  },
  {
    name: /^modules\.trusted$/,
    result: 'warn',
    note: 'A registry was running code this verifier does not know. The reads were still replayed byte for byte, but the code behind them is not one it vouches for.',
  },
  {
    name: /^reads\.coverage$/,
    result: 'skip',
    note: 'The seller stopped before reading any registry, so there are no reads to cover.',
  },
  {
    name: /^verdict\.reevaluated$/,
    result: 'skip',
    note: 'The verdict was not decided again here, because it did not come from the registry reads. The refusal rests on the check named in the line above.',
  },
  {
    name: /^read\./,
    label: 'read.<id>',
    result: 'skip',
    note: 'This kind of read is not one this verifier replays, so it was left out. The reads it does replay are listed above.',
  },

  // ---- the settlement ----
  {
    name: /^settlement$/,
    result: 'skip',
    detail: /no settlement addendum/,
    when: 'the receipt names no settlement',
    note: 'The receipt names no payment transaction, so there is none to look up. A receipt says who was resolved at one block, not that money moved.',
  },
  {
    name: /^settlement$/,
    result: 'skip',
    detail: /no EVM endpoint/,
    when: 'no Base Sepolia endpoint was given',
    note: 'This replay had no Base Sepolia connection, so the payment transaction the receipt names was not looked up.',
  },
  {
    name: /^settlement$/,
    result: 'skip',
    when: 'the connection cannot look up a transaction',
    note: 'The connection used here cannot look up a transaction, so the payment it names was not checked.',
  },
  {
    name: /^settlement$/,
    result: 'warn',
    note: 'The payment transaction the receipt names could not be settled against the receipt with certainty. Read the line above.',
  },

  // ---- a bundle: manifest, log, anchors ----
  {
    name: /^receipts\.recorder$/,
    result: 'warn',
    note: 'The receipts in this bundle were signed by a different recorder than the one that signed its manifest.',
  },
  {
    name: /^log\.segment$/,
    result: 'skip',
    note: 'The bundle holds no receipts, so it holds no log segment either.',
  },
  {
    name: /^log\.anchors$/,
    result: 'warn',
    note: 'Without an anchor on the chain, entries only prove the order they came in, not when they were made. Entries after the last anchor are a chain, and nothing says when they existed.',
  },
  {
    name: /^anchors\.online$/,
    result: 'skip',
    note: 'There is no log segment in this bundle, so there are no anchors to read from the chain.',
  },
  {
    name: /^anchors\.online$/,
    result: 'warn',
    note: 'The bundle names no anchor on the chain, so there was nothing to read back. The log can only show order, not time.',
  },
  {
    name: /^agentLog\.segment$/,
    result: 'skip',
    note: 'The bundle holds no log of what the agent did, so there is nothing to compare with the receipts.',
  },

  // ---- the owner attestation ----
  {
    name: /^(proof|status|owner|nonce|context|freshness|statement:.+)$/,
    label: 'proof, status, owner, nonce, context, freshness, statement:<type>',
    result: 'skip',
    note: 'An earlier attestation check did not pass, so this one was not made. Read the first one that did not.',
  },

  // ---- the ERC-8004 link (the command line tool and the server use these) ----
  {
    name: /^cis\.card_names_itself$/,
    result: 'warn',
    note: 'The agent’s card does not list itself in its registrations. The badge names it anyway, so this is a loose end, not a finding.',
  },
  {
    name: /\.owner$/,
    label: '<side>.owner (the ERC-8004 link)',
    result: 'warn',
    note: 'The ERC-8004 agent has an owner of its own on Base Sepolia. Linking the two agents proves nothing about who owns the Concordium account.',
  },
  {
    name: /^link\.erc_side_unpinned$/,
    result: 'warn',
    note: 'The document the ERC-8004 agent points to is not pinned by a hash on Concordium, so whoever controls it can change it at any time.',
  },
];

/** A rule's pattern as a reader would write it: "^recorder\\.accountable$" is "recorder.accountable". */
const plainPattern = (re: RegExp): string =>
  re.source.replace(/^\^/, '').replace(/\$$/, '').replace(/\\\./g, '.').replace(/\\/g, '');

/**
 * Every rule of the table, for the docs' page of checks (generated from this file, so the page and the app cannot disagree):
 * the check, whether it warns or skips, the reason it applies to (null: any), and the sentence the page shows.
 */
export const CHECK_NOTE_LIST: readonly {
  check: string;
  result: NotedResult;
  reason: string | null;
  note: string;
}[] = NOTES.map((n) => ({
  check: n.label ?? plainPattern(n.name),
  result: n.result,
  reason: n.when ?? (n.detail ? plainPattern(n.detail) : null),
  note: n.note,
}));

/**
 * The plain line for a check, or null when it needs none (a pass or a fail) or when nothing here explains it. A warn or skip with
 * no note is a bug of this table, and the test says so.
 */
export function explainCheck(name: string, result: string, detail: string): string | null {
  if (result !== 'warn' && result !== 'skip') return null;
  for (const n of NOTES)
    if (n.result === result && n.name.test(name) && (n.detail === undefined || n.detail.test(detail)))
      return n.note;
  return null;
}
