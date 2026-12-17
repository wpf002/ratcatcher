/**
 * Text is handled as latin1, so one character is always one byte and any input survives.
 * A "word" is a maximal run of ASCII letters, digits or non-ASCII bytes. Everything between
 * two words is a "gap". Splitting depends only on the characters themselves, which means a
 * search phrase splits the same way inside a line as it does alone. Search relies on that.
 */
export const WORD = new Uint8Array(256);
const DIGIT = new Uint8Array(256);
for (let c = 0; c < 256; c++) {
  const digit = c >= 48 && c <= 57;
  if (digit) DIGIT[c] = 1;
  if (digit || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c >= 128) WORD[c] = 1;
}

export interface Token {
  word: boolean;
  text: string;
}

export function tokenize(s: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const start = i;
    const kind = WORD[s.charCodeAt(i)];
    do i++;
    while (i < s.length && WORD[s.charCodeAt(i)] === kind);
    out.push({ word: kind === 1, text: s.slice(start, i) });
  }
  return out;
}

export function hasDigit(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (DIGIT[s.charCodeAt(i)]) return true;
  return false;
}

/** ASCII-only folding. Full Unicode folding would rewrite bytes inside UTF-8 sequences. */
export function foldAscii(s: string): string {
  return /[A-Z]/.test(s) ? s.replace(/[A-Z]+/g, (m) => m.toLowerCase()) : s;
}
