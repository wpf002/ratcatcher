import { hasDigit, tokenize, WORD } from "./tokenize.ts";

/**
 * One piece of a template: fixed text, or `null` where each line has its own value.
 * A tail is a value that swallows the rest of the line, gaps included.
 */
export interface Part {
  word: boolean;
  text: string | null;
  tail?: boolean;
}
export type Template = Part[];

const MAX_TOKENS = 1024;
/** A pattern needs at least this many lines before its words are worth separate columns. */
const MIN_SUPPORT = 8;
const SLOT = "\x11";
const ESC = "\x12";

function keyOf(parts: Part[]): string {
  let k = "";
  for (const p of parts) k += p.tail ? ESC + "0" : p.text === null ? SLOT : p.text.replace(/[\x11\x12]/g, (c) => ESC + (c === SLOT ? "1" : "2"));
  return k;
}

export const encodeTemplate = keyOf;

export function decodeTemplate(s: string): Template {
  const parts: Part[] = [];
  let text = "";
  const flush = () => {
    for (const tok of tokenize(text)) parts.push({ word: tok.word, text: tok.text });
    text = "";
  };
  for (let i = 0; i < s.length; i++) {
    if (s[i] === SLOT) {
      flush();
      parts.push({ word: true, text: null });
    } else if (s[i] === ESC) {
      const kind = s[++i];
      if (kind === "0") {
        flush();
        parts.push({ word: false, text: null, tail: true });
        return parts;
      }
      text += kind === "1" ? SLOT : ESC;
    }
    else text += s[i];
  }
  flush();
  return parts;
}

const DASH = 45;
/** Where the dashes sit inside a UUID, counted from its first character. */
const UUID_DASHES = [8, 13, 18, 23];
const UUID_LENGTH = 36;
const FIRST_DASH = UUID_DASHES[0];

const HEX_DIGIT = new Uint8Array(256);
for (const c of "0123456789abcdefABCDEF") HEX_DIGIT[c.charCodeAt(0)] = 1;

function isUuidAt(line: string, start: number): boolean {
  if (start < 0 || start + UUID_LENGTH > line.length) return false;
  for (let i = 0; i < UUID_LENGTH; i++) {
    const c = line.charCodeAt(start + i);
    if (UUID_DASHES.includes(i) ? c !== DASH : !HEX_DIGIT[c]) return false;
  }
  return true;
}

/**
 * Character ranges of UUIDs in the line, leftmost first and never overlapping. A UUID piece can be
 * all letters ("dfab"), and without this check it would count as fixed text and split one pattern
 * into thousands of rare ones. Lines without a dash cost one indexOf.
 */
function uuidSpans(line: string): number[] {
  const spans: number[] = [];
  let end = 0;
  for (let at = line.indexOf("-"); at >= 0; at = line.indexOf("-", at + 1)) {
    const start = at - FIRST_DASH;
    if (start < end || !isUuidAt(line, start)) continue;
    end = start + UUID_LENGTH;
    spans.push(start, end);
  }
  return spans;
}

function inSpans(spans: number[], at: number): boolean {
  for (let i = 0; i < spans.length; i += 2) if (at >= spans[i] && at < spans[i + 1]) return true;
  return false;
}

/** Word characters split into letters and digits, so one pass over a word says whether it holds a digit. */
const LETTER_CLASS = 1;
const DIGIT_CLASS = 2;
const WORD_CLASS = new Uint8Array(256);
for (let c = 0; c < 256; c++) if (WORD[c]) WORD_CLASS[c] = hasDigit(String.fromCharCode(c)) ? DIGIT_CLASS : LETTER_CLASS;

const QUOTE = 34;
const COLON = 58;

/**
 * A one-word JSON string value (`"user":"alice"`). Words like these vary from line to line without
 * a digit in them, and as fixed text every user or service name would start its own pattern.
 * Logfmt's `user=alice` is left alone: on HealthApp it cost 8% because many `=` words are constant.
 */
function isFieldValue(line: string, start: number, end: number): boolean {
  return (
    line.charCodeAt(start - 1) === QUOTE &&
    line.charCodeAt(start - 2) === COLON &&
    line.charCodeAt(start - 3) === QUOTE &&
    line.charCodeAt(end) === QUOTE
  );
}

/**
 * First guess: any word containing a digit, inside a UUID, or standing alone as a field's value is
 * a value. Everything else is fixed.
 */
function skeleton(line: string): string | null {
  const spans = uuidSpans(line);
  const end = line.length;
  let key = "";
  let i = 0;
  let copied = 0;
  let tokens = 0;
  while (i < end) {
    if (++tokens > MAX_TOKENS) return null;
    if (!WORD[line.charCodeAt(i)]) {
      do i++;
      while (i < end && !WORD[line.charCodeAt(i)]);
      continue;
    }
    const start = i;
    let classes = 0;
    let wordClass: number;
    while (i < end && (wordClass = WORD_CLASS[line.charCodeAt(i)]) !== 0) {
      classes |= wordClass;
      i++;
    }
    if (classes & DIGIT_CLASS || inSpans(spans, start) || isFieldValue(line, start, i)) {
      key += line.slice(copied, start) + SLOT;
      copied = i;
    }
  }
  return key + line.slice(copied);
}

/** Skeletons are keyed on raw text, so a line that itself contains \x11 needs care. */
function skeletonParts(line: string): Part[] {
  const spans = uuidSpans(line);
  let at = 0;
  return tokenize(line).map((t) => {
    const start = at;
    at += t.text.length;
    const value = t.word && (hasDigit(t.text) || inSpans(spans, start) || isFieldValue(line, start, at));
    return { word: t.word, text: value ? null : t.text };
  });
}

/**
 * Plain words can be values too (user names, hosts). Templates with the same gaps are split on
 * their steadiest word; when no word is steady, the words that differ become value slots.
 */
function generalize(group: Part[][]): void {
  if (group.length <= 3) return;
  const width = group[0].length;
  const varying: number[] = [];
  let best = -1;
  let bestCount = Infinity;
  for (let p = 0; p < width; p++) {
    if (!group[0][p].word) continue;
    const seen = new Set<string | null>();
    for (const t of group) seen.add(t[p].text);
    if (seen.size < 2) continue;
    varying.push(p);
    if (seen.size < bestCount) {
      bestCount = seen.size;
      best = p;
    }
  }
  if (best < 0) return;
  if (bestCount <= 16 && bestCount * 2 <= group.length) {
    const split = new Map<string | null, Part[][]>();
    for (const t of group) {
      const k = t[best].text;
      const list = split.get(k);
      if (list) list.push(t);
      else split.set(k, [t]);
    }
    for (const g of split.values()) generalize(g);
    return;
  }
  for (const t of group) for (const p of varying) t[p] = { word: true, text: null };
}

export function buildTemplates(lines: string[]): { templates: Template[]; ids: Uint32Array } {
  const first = new Map<string, number>();
  const raw: Part[][] = [];
  const rough = new Int32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let key = skeleton(line);
    if (key === null) {
      rough[i] = -1;
      continue;
    }
    if (line.includes(SLOT)) key = ESC + keyOf(skeletonParts(line));
    let id = first.get(key);
    if (id === undefined) {
      id = raw.length;
      first.set(key, id);
      raw.push(skeletonParts(line));
    }
    rough[i] = id;
  }

  const shapes = new Map<string, Part[][]>();
  for (const parts of raw) {
    let shape = "";
    for (const p of parts) shape += p.word ? "w" : p.text;
    const list = shapes.get(shape);
    if (list) list.push(parts);
    else shapes.set(shape, [parts]);
  }
  for (const group of shapes.values()) generalize(group);

  const support = new Uint32Array(raw.length);
  for (const r of rough) if (r >= 0) support[r]++;
  cutRarePatterns(raw, support);

  const templates: Template[] = [];
  const final = new Map<string, number>();
  const intern = (parts: Part[]) => {
    const key = keyOf(parts);
    let id = final.get(key);
    if (id === undefined) {
      id = templates.length;
      final.set(key, id);
      templates.push(parts);
    }
    return id;
  };
  const remap = new Int32Array(raw.length).fill(-1);
  const ids = new Uint32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const r = rough[i];
    if (r < 0) ids[i] = intern([TAIL]);
    else {
      if (remap[r] < 0) remap[r] = intern(raw[r]);
      ids[i] = remap[r];
    }
  }
  return { templates, ids };
}

const TAIL: Part = { word: false, text: null, tail: true };
const label = (p: Part) => (p.tail ? "t" : p.text === null ? "v" : "s" + p.text);

class Trie {
  private next = new Map<string, number>();
  step(from: number, p: Part): number {
    const key = from + "|" + label(p);
    let n = this.next.get(key);
    if (n === undefined) this.next.set(key, (n = this.next.size + 1));
    return n;
  }
}

/** Where a pattern turns into something few lines share, keep the rest of the line whole. */
function cutRarePatterns(raw: Part[][], support: Uint32Array): void {
  const trie = new Trie();
  const lines: number[] = [];
  const paths = raw.map((parts, r) => {
    let node = 0;
    return parts.map((p) => {
      node = trie.step(node, p);
      lines[node] = (lines[node] ?? 0) + support[r];
      return node;
    });
  });
  raw.forEach((parts, r) => {
    const cut = paths[r].findIndex((n) => lines[n] < MIN_SUPPORT);
    if (cut >= 0) raw[r] = [...parts.slice(0, cut), TAIL];
  });
}

/**
 * Gives every value slot a column. Templates that start the same way share the columns of that
 * shared start, so a timestamp every line begins with is stored once, in line order.
 */
export function assignColumns(templates: Template[]): { slots: number[][]; users: number[][] } {
  const trie = new Trie();
  const columnOf = new Map<number, number>();
  const users: number[][] = [];
  const slots = templates.map((parts, id) => {
    const cols: number[] = [];
    let node = 0;
    for (const p of parts) {
      node = trie.step(node, p);
      if (p.text !== null) continue;
      let c = columnOf.get(node);
      if (c === undefined) {
        c = users.length;
        users.push([]);
        columnOf.set(node, c);
      }
      users[c].push(id);
      cols.push(c);
    }
    return cols;
  });
  return { slots, users };
}
