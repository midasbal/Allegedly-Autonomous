import type { Command } from '../command.js';
import { attestCommand } from './attest.js';
import { auditCommand } from './audit.js';
import { bindCommand } from './bind.js';
import { bundleCommand } from './bundle.js';
import { cardCommand } from './card.js';
import { logCommand } from './log.js';
import { mandateCommand } from './mandate.js';
import { modulesCommand } from './modules.js';
import { replayCommand } from './replay.js';
import { resolveCommand } from './resolve.js';

/** The command registry. */
export const COMMANDS: readonly Command[] = [
  resolveCommand,
  replayCommand,
  bindCommand,
  modulesCommand,
  mandateCommand,
  cardCommand,
  attestCommand,
  logCommand,
  auditCommand,
  bundleCommand,
];
