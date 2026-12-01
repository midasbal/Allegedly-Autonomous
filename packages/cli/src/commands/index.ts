import type { Command } from '../command.js';
import { replayCommand } from './replay.js';
import { resolveCommand } from './resolve.js';

/**
 * The command registry. Agent-side binding commands (building and signing the CIS-8 canonical bytes)
 * are added here in a later pass, as further entries of this list.
 */
export const COMMANDS: readonly Command[] = [resolveCommand, replayCommand];
