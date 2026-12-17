export interface TextPart {
  text: string;
  match: boolean;
}

const foldAscii = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** Splits a line around every occurrence of the phrase. Case folding matches the engine: A to Z only. */
export function splitMatches(line: string, phrase: string, ignoreCase: boolean): TextPart[] {
  if (phrase === "") return [{ text: line, match: false }];
  const haystack = ignoreCase ? foldAscii(line) : line;
  const needle = ignoreCase ? foldAscii(phrase) : phrase;
  const parts: TextPart[] = [];
  let from = 0;
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
    if (at > from) parts.push({ text: line.slice(from, at), match: false });
    parts.push({ text: line.slice(at, at + needle.length), match: true });
    from = at + needle.length;
  }
  if (from < line.length) parts.push({ text: line.slice(from), match: false });
  return parts;
}
