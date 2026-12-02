import type { Command } from '../command.js';
import { bindCommand } from './bind.js';
import { modulesCommand } from './modules.js';
import { replayCommand } from './replay.js';
import { resolveCommand } from './resolve.js';

/** The command registry. */
export const COMMANDS: readonly Command[] = [resolveCommand, replayCommand, bindCommand, modulesCommand];
