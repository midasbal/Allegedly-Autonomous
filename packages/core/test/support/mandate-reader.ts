// Test support. A reader that answers getMetadata with a value the test chooses, and passes every other call to the
// reader it wraps. The answers are CONSTRUCTED, not recorded: the parameter is the JSON of the arguments in hex, the return
// is a Some or None byte string. That is enough for the resolver and the replay, which only move these bytes and decode
// them with the same function, to be tested over every mandate status. Receipts of the live mandate runs are the recorded
// ones (see the mandate fixtures made from live receipts).
import type { ChainReader } from '../../src/chain/reader.js';

const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex');

export const asciiHex = (text: string): string => Buffer.from(text, 'latin1').toString('hex');

/** `valueHex` null: the agent has no entry. "": an empty entry. Otherwise the stored bytes in hex. */
export function withMandate(base: ChainReader, valueHex: string | null): ChainReader {
  const isMetadata = (entrypoint: string): boolean => entrypoint === 'getMetadata';
  return {
    genesisHash: () => base.genesisHash(),
    finalizedBlock: () => base.finalizedBlock(),
    blockInfo: (hash) => base.blockInfo(hash),
    moduleRefAt: (contract, blockHash) => base.moduleRefAt(contract, blockHash),
    encodeParameter: (args) =>
      isMetadata(args.entrypoint)
        ? Promise.resolve(hexOf(JSON.stringify(args.json)))
        : base.encodeParameter(args),
    invoke: (args) =>
      isMetadata(args.entrypoint)
        ? Promise.resolve(valueHex === null ? '00' : `01${valueHex}`)
        : base.invoke(args),
    decodeReturn: (args) => {
      if (!isMetadata(args.entrypoint)) return base.decodeReturn(args);
      if (args.returnHex === '00') return Promise.resolve({ None: [] });
      const bytes = (args.returnHex.slice(2).match(/../g) ?? []).map((b) => BigInt(parseInt(b, 16)));
      return Promise.resolve({ Some: [bytes] });
    },
  };
}

/** Counts the calls made for each entrypoint, to show what was and was not read. */
export function countingReads(base: ChainReader): { reader: ChainReader; invoked: string[] } {
  const invoked: string[] = [];
  return {
    invoked,
    reader: {
      genesisHash: () => base.genesisHash(),
      finalizedBlock: () => base.finalizedBlock(),
      blockInfo: (hash) => base.blockInfo(hash),
      moduleRefAt: (contract, blockHash) => base.moduleRefAt(contract, blockHash),
      encodeParameter: (args) => base.encodeParameter(args),
      invoke: (args) => {
        invoked.push(args.entrypoint);
        return base.invoke(args);
      },
      decodeReturn: (args) => base.decodeReturn(args),
    },
  };
}
