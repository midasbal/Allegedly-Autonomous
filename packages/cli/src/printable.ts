// Text that somebody else wrote (a card URL, a token URI, a revocation reason) is shown on a terminal only after hidden and control
// characters are replaced, and cut. A terminal obeys escape sequences, so an unfiltered string could rewrite what is on screen.
const hidden = (cp: number): boolean =>
  cp <= 0x1f ||
  (cp >= 0x7f && cp <= 0x9f) ||
  cp === 0xad ||
  cp === 0x61c ||
  cp === 0x180e ||
  (cp >= 0x200b && cp <= 0x200f) ||
  (cp >= 0x2028 && cp <= 0x202e) ||
  (cp >= 0x2060 && cp <= 0x2069) ||
  cp === 0xfeff ||
  (cp >= 0xfff9 && cp <= 0xfffb);

/** The text with every hidden or control character replaced by "?", and at most `max` characters. */
export function printable(text: string, max = 200): string {
  const chars = Array.from(text);
  const shown = chars
    .slice(0, max)
    .map((char) => (hidden(char.codePointAt(0)!) ? '?' : char))
    .join('');
  return chars.length > max ? `${shown}...` : shown;
}
