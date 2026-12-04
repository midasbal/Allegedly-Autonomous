// Code points that can hide text or reorder it when it is shown to a person or read by a model: control characters, the soft hyphen,
// combining and joining fillers, the Arabic letter mark, the Mongolian free variation selectors and vowel separator, Hangul and
// Khmer fillers, zero-width and bidirectional controls, line and paragraph separators, the invisible operators and the deprecated
// format characters U+206A to U+206F, variation selectors, the byte order mark, the half-width Hangul filler, the interlinear
// annotation marks, the shorthand format controls U+1BCA0 to U+1BCA3, the musical invisible formatting characters and the Unicode
// tag block (which can carry a whole hidden sentence of ASCII). Text from the outside has these replaced before it is
// returned by a tool or printed on a terminal. The list is numbers on purpose: no invisible character is in this file.
export const HIDDEN_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff9, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
];

export const isHiddenCodePoint = (codePoint: number): boolean =>
  HIDDEN_RANGES.some(([low, high]) => codePoint >= low && codePoint <= high);

/** The text with every hidden code point replaced (not removed, so the position of the change stays visible). */
export function replaceHidden(text: string, replacement: string): string {
  let out = '';
  for (const char of text) out += isHiddenCodePoint(char.codePointAt(0)!) ? replacement : char;
  return out;
}

/**
 * JSON text (as JSON.stringify writes it) with every hidden code point written as a JSON escape instead of left raw. The line feed is
 * left: with an indent it is the structure of the text, and JSON.stringify has already escaped every control character inside a string.
 */
export function escapeHiddenForJson(json: string): string {
  let out = '';
  for (const char of json) {
    const cp = char.codePointAt(0)!;
    if (cp === 0x0a || !isHiddenCodePoint(cp)) out += char;
    else if (cp <= 0xffff) out += `\\u${cp.toString(16).padStart(4, '0')}`;
    else {
      const high = 0xd800 + ((cp - 0x10000) >> 10);
      const low = 0xdc00 + ((cp - 0x10000) & 0x3ff);
      out += `\\u${high.toString(16)}\\u${low.toString(16)}`;
    }
  }
  return out;
}
