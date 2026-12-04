import { EXIT, UsageError, type Command } from './command.js';
import { COMMANDS } from './commands/index.js';
import { guardContext, nodeContext, type CliContext } from './context.js';

export { EXIT, LIMITS, UsageError, type Command } from './command.js';
export { COMMANDS } from './commands/index.js';
export { decodePaymentText, resolveCommand } from './commands/resolve.js';
export { formatReport, replayCommand } from './commands/replay.js';
export { bindCommand, formatChecks } from './commands/bind.js';
export { mandateCommand } from './commands/mandate.js';
export { cardCommand, formatCardEvidence } from './commands/card.js';
export { guardContext, nodeContext, readerFromEnv, type CliContext } from './context.js';
export { guardedText, printable, safeJson, safeLines } from './printable.js';

function helpText(): string {
  const lines = COMMANDS.map((c) => `  ${c.name.padEnd(10)} ${c.summary}`);
  return `allegedly: resolve the accountable agent behind an x402 payment, and replay receipts\n\nUsage: allegedly <command> [options]\n\nCommands:\n${lines.join('\n')}\n\nRun allegedly <command> --help for details.\n`;
}

/** Runs the CLI and returns the exit code. It never calls process.exit, so tests can run it in process. */
export async function run(
  argv: string[],
  rawContext: CliContext = nodeContext(),
  commands: readonly Command[] = COMMANDS,
): Promise<number> {
  // the ONE output path: no command, and no line of this function, is given the unguarded stdout or stderr
  const ctx = guardContext(rawContext);
  const [name, ...rest] = argv;
  if (name === undefined || name === '--help' || name === '-h' || name === 'help') {
    ctx.stdout(helpText());
    return name === undefined ? EXIT.usage : EXIT.ok;
  }
  const command = commands.find((c) => c.name === name);
  if (!command) {
    ctx.stderr(`unknown command ${name.slice(0, 40)}\n\n${helpText()}`);
    return EXIT.usage;
  }
  try {
    return await command.run(rest, ctx);
  } catch (error) {
    if (error instanceof UsageError) {
      ctx.stderr(`${error.message}\n\n${command.usage}\n`);
      return EXIT.usage;
    }
    // An unexpected error stops the command with a bounded message and a non-zero exit code.
    ctx.stderr(`error: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}\n`);
    return EXIT.usage;
  }
}
