// Text that somebody else wrote (a card URL, a token URI, a revocation reason, a name in a card) is shown on a terminal only after hidden
// and control characters are replaced. A terminal obeys escape sequences, so an unfiltered string could rewrite what is on screen, and a
// bidirectional control can reorder it. The list of hidden code points is the core's (hidden-text.ts), shared with the MCP server.
import { escapeHiddenForJson, isHiddenCodePoint } from '@allegedly-autonomous/core';

/** The text with every hidden or control character replaced by "?", and at most `max` characters. */
export function printable(text: string, max = 200): string {
  const chars = Array.from(text);
  const shown = chars
    .slice(0, max)
    .map((char) => (isHiddenCodePoint(char.codePointAt(0)!) ? '?' : char))
    .join('');
  return chars.length > max ? `${shown}...` : shown;
}

/**
 * The text of a whole output (many lines) with every hidden or control character replaced by "?", except the line feed. It is the last
 * thing every line the key and link commands print goes through, so a value that was not wrapped in printable() one by one (a check
 * name built from card text, a namespace from a registry, an owner string) still cannot carry an escape sequence to the terminal.
 */
export function safeLines(text: string): string {
  let out = '';
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    out += cp !== 0x0a && isHiddenCodePoint(cp) ? '?' : char;
  }
  return out;
}

/** JSON text with every hidden character written as a JSON escape: the same data, nothing raw that a terminal would act on. */
export const safeJson = (json: string): string => escapeHiddenForJson(json);

/**
 * What every write to stdout or stderr passes through, whichever command made it: text that is JSON (an object or an array that
 * parses) goes through safeJson, which keeps the data; anything else goes through safeLines. A command does not choose, and does not
 * need to know: there is no way to write to a terminal around this (see guardContext in context.ts).
 */
export function guardedText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return safeJson(text);
    } catch {
      // not JSON after all: it is text
    }
  }
  return safeLines(text);
}
