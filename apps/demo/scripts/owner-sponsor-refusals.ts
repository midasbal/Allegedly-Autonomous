// Live refusals of the owner sponsor service: transactions an owner signs that the sponsor must NOT co-sign. Each is built offline,
// signed by the owner account with its own key, and posted to the service; the service answers with a refusal and signs
// nothing. Nothing here moves CCD: the only transfer, to the sponsor's own account, is refused before the sponsor signs.
//
//   tsx scripts/owner-sponsor-refusals.ts <sponsor url> <owner address> <owner key file> <sponsor address>
import { readFileSync } from 'node:fs';
import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  Energy,
  Parameter,
  ReceiveName,
  SequenceNumber,
  Transaction,
  TransactionExpiry,
  buildBasicAccountSigner,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';

const [url, ownerAddress, keyFile, sponsorAddress] = process.argv.slice(2);
if (!url || !ownerAddress || !keyFile || !sponsorAddress)
  throw new Error('usage: <sponsor url> <owner address> <owner key file> <sponsor address>');
const key = readFileSync(keyFile, 'utf8').trim();
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const sender = AccountAddress.fromBase58(ownerAddress);
const sponsor = AccountAddress.fromBase58(sponsorAddress);
const nonce = (await node.getNextAccountNonce(sender)).nonce;
const meta = {
  sender,
  nonce: SequenceNumber.create(Number(nonce)),
  expiry: TransactionExpiry.futureMinutes(5),
};
const toJson = (signed: unknown): unknown =>
  JSON.parse(
    JSON.stringify(Transaction.toJSON(signed as never), (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    ),
  );
const update = (index: bigint, name: string, energy = 3000n) =>
  Transaction.updateContract(
    {
      amount: CcdAmount.zero(),
      address: ContractAddress.create(index, 0n),
      receiveName: ReceiveName.fromString(name),
      message: Parameter.fromHexString('00'),
    },
    Energy.create(energy),
  )
    .addMetadata(meta)
    .addSponsor(sponsor)
    .build();

const cases: { label: string; build: () => unknown }[] = [
  {
    label: 'a plain CCD transfer to the sponsor own account',
    build: () =>
      Transaction.transfer({ toAddress: sponsor, amount: CcdAmount.fromMicroCcd(1_000_000n) })
        .addMetadata(meta)
        .addSponsor(sponsor)
        .build(),
  },
  {
    label: 'a contract outside the trusted registries (index 4242)',
    build: () => update(4242n, 'CIS-8004.register'),
  },
  {
    label: 'an entrypoint outside the allow-list, on the agent registry (CIS-8004.revoke)',
    build: () => update(12802n, 'CIS-8004.revoke'),
  },
  {
    label: 'an allowed call signed with far more energy than it may use (1,000,000)',
    build: () => update(12801n, 'CIS-8.registerExternalKey', 1_000_000n),
  },
];
for (const c of cases) {
  const signed = await Transaction.sign(c.build() as never, buildBasicAccountSigner(key));
  const response = await fetch(`${url.replace(/\/+$/, '')}/sponsor/owner-transaction`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ transaction: toJson(signed) }),
  });
  console.log(JSON.stringify({ case: c.label, status: response.status, body: await response.json() }));
}
process.exit(0);
