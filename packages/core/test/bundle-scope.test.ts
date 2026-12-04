// What "one relationship" means for a Concordium account: a receipt belongs to the bundle when the account is the payer, or the owner of
// the selected agent, or the owner of the selected agent's key registration. In any other role it does not. The text that says so is in
// spec/threat-model.md ("What \"one relationship\" means"), in spec/bundle-v1.schema.json, in the README and in `allegedly bundle`'s help.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRelationship, receiptMatchesRelationship } from '../src/bundle.js';

const ACCOUNT = '3zbjRRhfm5EEGNMQS6CcVDDZPbuqb3fBbr16HUq1f17XNis49C';
const OTHER = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const relationship = parseRelationship(ACCOUNT)!;

/** A receipt of version 2 with only the fields the selection reads, and the account in the role given. */
function receipt(role: string | null, v: '1' | '2' = '2') {
  const body: Record<string, unknown> = {
    payer: { address: OTHER, publicKey: null },
    decoded: {
      selected: { tokenId: '6b06000000000000', owner: OTHER, keyOwner: OTHER },
      matches: [],
      mandate: null,
    },
    payment: { tokenClaim: null, requirements: { payTo: OTHER, extra: { feePayer: OTHER } } },
    policy: { pin: undefined },
    recorder: { address: '0x0000000000000000000000000000000000000001' },
  };
  const decoded = body['decoded'] as Record<string, unknown>;
  const payment = body['payment'] as { requirements: { payTo: string; extra: { feePayer: string } } };
  switch (role) {
    case 'payer':
      body['payer'] = { address: ACCOUNT, publicKey: null };
      break;
    case 'selected owner':
      (decoded['selected'] as Record<string, unknown>)['owner'] = ACCOUNT;
      break;
    case 'selected key owner':
      (decoded['selected'] as Record<string, unknown>)['keyOwner'] = ACCOUNT;
      break;
    case 'payee':
      payment.requirements.payTo = ACCOUNT;
      break;
    case 'sponsor':
      payment.requirements.extra.feePayer = ACCOUNT;
      break;
    case 'mandate owner':
      decoded['mandate'] = { status: 'valid', parsed: { owner: ACCOUNT } };
      break;
    case 'pin owner':
      body['policy'] = { pin: { expectedOwner: ACCOUNT } };
      break;
    case 'owner of an unselected agent':
      decoded['matches'] = [{ namespace: 'eip155', agent: { tokenId: '1', owner: ACCOUNT } }];
      break;
    case 'recorder':
      body['recorder'] = { address: ACCOUNT };
      break;
    default:
      break;
  }
  return { v, id: 'a'.repeat(64), body } as never;
}

describe('a bundle for a Concordium account', () => {
  it('reads the account as a relationship of kind ccd-account', () => {
    expect(relationship).toEqual({ kind: 'ccd-account', value: ACCOUNT });
  });

  it.each(['payer', 'selected owner', 'selected key owner'])(
    'collects a receipt where the account is the %s',
    (role) => {
      expect(receiptMatchesRelationship(receipt(role), relationship)).toBe(true);
    },
  );

  it.each(['payee', 'sponsor', 'mandate owner', 'pin owner', 'owner of an unselected agent', 'recorder'])(
    'does not collect a receipt where the account is only the %s',
    (role) => {
      expect(receiptMatchesRelationship(receipt(role), relationship)).toBe(false);
    },
  );

  it('does not collect a receipt where the account does not appear, a refusal that selected no agent (unless the account is the payer), or a version 1 receipt', () => {
    expect(receiptMatchesRelationship(receipt(null), relationship)).toBe(false);
    const noSelection = receipt(null) as unknown as { body: { decoded: { selected: unknown } } };
    noSelection.body.decoded.selected = null;
    expect(receiptMatchesRelationship(noSelection as never, relationship)).toBe(false);
    const payerRefusal = receipt('payer') as unknown as { body: { decoded: { selected: unknown } } };
    payerRefusal.body.decoded.selected = null;
    expect(receiptMatchesRelationship(payerRefusal as never, relationship)).toBe(true);
    expect(receiptMatchesRelationship(receipt('payer', '1'), relationship)).toBe(false);
  });

  it('is said the same way in the spec, the schema, the README and the CLI help', () => {
    const root = resolve(new URL('../../..', import.meta.url).pathname);
    const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
    expect(read('spec/threat-model.md')).toContain(
      'does not belong to it: as the account that was paid, as the recorder or the sponsor',
    );
    expect(read('spec/bundle-v1.schema.json')).toContain('or the owner of the agent the payment resolved to');
    expect(read('README.md')).toContain(
      'receipts where it only received the payment, sponsored it, or is named in a mandate or a pin are not included',
    );
    expect(read('packages/cli/src/commands/bundle.ts')).toContain(
      'is named by a mandate or a pin is not\npart of the bundle',
    );
  });
});
