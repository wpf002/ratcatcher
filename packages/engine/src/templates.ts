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

function isUuidAt(text: string, start: number, lineEnd: number): boolean {
  if (start + UUID_LENGTH > lineEnd) return false;
  for (let i = 0; i < UUID_LENGTH; i++) {
    const c = text.charCodeAt(start + i);
    if (UUID_DASHES.includes(i) ? c !== DASH : !HEX_DIGIT[c]) return false;
  }
  return true;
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
 * Lines in a block are separated by newlines, so the check never reaches into the line before or after.
 */
function isFieldValue(text: string, start: number, end: number): boolean {
  return (
    text.charCodeAt(start - 1) === QUOTE &&
    text.charCodeAt(start - 2) === COLON &&
    text.charCodeAt(start - 3) === QUOTE &&
    text.charCodeAt(end) === QUOTE
  );
}

/**
 * Lines as offsets into one string: line i runs from starts[i] up to its newline at starts[i + 1] - 1.
 * Scanning one flat string is faster than scanning the sliced strings `split` returns.
 */
export interface LineIndex {
  text: string;
  starts: Int32Array;
}

/** Indexes the lines in the first `length` characters of `text`. */
export function indexLines(text: string, length: number): LineIndex {
  let count = 1;
  for (let at = text.indexOf("\n"); at >= 0 && at < length; at = text.indexOf("\n", at + 1)) count++;
  const starts = new Int32Array(count + 1);
  for (let line = 1, at = text.indexOf("\n"); line < count; at = text.indexOf("\n", at + 1)) starts[line++] = at + 1;
  starts[count] = length + 1;
  return { text, starts };
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
/** Stands for a value word in a skeleton's hash. It is outside the range of a latin1 character. */
const VALUE_MARK = 0x100;

/**
 * A line's skeleton: the line with its value words taken out. The first guess at the values: any
 * word containing a digit, inside a UUID, or standing alone as a field's value. Everything else is
 * fixed. Two lines share a skeleton when their fixed text matches piece for piece.
 *
 * Scanning builds no string. It records where the value words sit and hashes the fixed text, so a
 * line whose skeleton was already seen costs one scan and one comparison.
 */
class SkeletonScanner {
  /** Start and end of each value word in the last line scanned. */
  readonly values = new Int32Array(2 * MAX_TOKENS);
  valueCount = 0;
  hash = 0;

  /**
   * Returns false when the line has too many tokens to template.
   *
   * UUIDs are found where they are checked: a dash in a gap may close a UUID's first piece, and a word
   * starting at a UUID or inside the last one found is a value. A UUID piece can be all letters ("dfab"),
   * and as fixed text it would split one pattern into thousands of rare ones.
   */
  scan(text: string, lineStart: number, lineEnd: number): boolean {
    const values = this.values;
    let valueCount = 0;
    let hash = FNV_OFFSET;
    let i = lineStart;
    let tokens = 0;
    let uuidEnd = lineStart;
    while (i < lineEnd) {
      if (++tokens > MAX_TOKENS) return false;
      let c = text.charCodeAt(i);
      if (!WORD[c]) {
        do {
          hash = Math.imul(hash ^ c, FNV_PRIME);
          if (c === DASH) {
            const start = i - FIRST_DASH;
            if (start >= uuidEnd && isUuidAt(text, start, lineEnd)) uuidEnd = start + UUID_LENGTH;
          }
          c = text.charCodeAt(++i);
        } while (i < lineEnd && !WORD[c]);
        continue;
      }
      const start = i;
      let classes = 0;
      let wordHash = hash;
      let wordClass: number;
      while (i < lineEnd && (wordClass = WORD_CLASS[(c = text.charCodeAt(i))]) !== 0) {
        classes |= wordClass;
        wordHash = Math.imul(wordHash ^ c, FNV_PRIME);
        i++;
      }
      if (
        classes & DIGIT_CLASS ||
        start < uuidEnd ||
        (text.charCodeAt(start + FIRST_DASH) === DASH && isUuidAt(text, start, lineEnd)) ||
        isFieldValue(text, start, i)
      ) {
        values[2 * valueCount] = start;
        values[2 * valueCount + 1] = i;
        valueCount++;
        hash = Math.imul(hash ^ VALUE_MARK, FNV_PRIME);
      } else hash = wordHash;
    }
    this.valueCount = valueCount;
    this.hash = hash;
    return true;
  }

  /** Whether the line just scanned has the same fixed text, piece for piece, as an earlier one. */
  matches(text: string, lineStart: number, lineEnd: number, earlier: Skeleton): boolean {
    const count = this.valueCount;
    if (count * 2 !== earlier.values.length) return false;
    let at = lineStart;
    let other = earlier.start;
    for (let v = 0; v <= count; v++) {
      const pieceEnd = v < count ? this.values[2 * v] : lineEnd;
      const otherEnd = v < count ? earlier.values[2 * v] : earlier.end;
      if (pieceEnd - at !== otherEnd - other) return false;
      for (; at < pieceEnd; at++, other++) if (text.charCodeAt(at) !== text.charCodeAt(other)) return false;
      if (v < count) {
        at = this.values[2 * v + 1];
        other = earlier.values[2 * v + 1];
      }
    }
    return true;
  }

  /** The line just scanned, kept for later comparisons. */
  keep(lineStart: number, lineEnd: number): Skeleton {
    return { start: lineStart, end: lineEnd, values: this.values.slice(0, 2 * this.valueCount) };
  }
}

/** A line, as offsets into the block's text, and where its value words sit. */
interface Skeleton {
  start: number;
  end: number;
  values: Int32Array;
}

function skeletonParts(text: string, { start, end, values }: Skeleton): Part[] {
  let at = start;
  let next = 0;
  return tokenize(text.slice(start, end)).map((t) => {
    const tokenStart = at;
    at += t.text.length;
    if (t.word && values[next] === tokenStart) {
      next += 2;
      return { word: true, text: null };
    }
    return { word: t.word, text: t.text };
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

export function buildTemplates({ text, starts }: LineIndex): { templates: Template[]; ids: Uint32Array } {
  const count = starts.length - 1;
  const scanner = new SkeletonScanner();
  const kept: Skeleton[] = [];
  /** First pattern with each hash; later ones with the same hash chain through `sameHash`. */
  const byHash = new Map<number, number>();
  const sameHash: number[] = [];
  const rough = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const lineStart = starts[i];
    const lineEnd = starts[i + 1] - 1;
    if (!scanner.scan(text, lineStart, lineEnd)) {
      rough[i] = -1;
      continue;
    }
    let id = byHash.get(scanner.hash) ?? -1;
    while (id >= 0 && !scanner.matches(text, lineStart, lineEnd, kept[id])) id = sameHash[id];
    if (id < 0) {
      id = kept.length;
      kept.push(scanner.keep(lineStart, lineEnd));
      sameHash.push(byHash.get(scanner.hash) ?? -1);
      byHash.set(scanner.hash, id);
    }
    rough[i] = id;
  }
  const raw = kept.map((line) => skeletonParts(text, line));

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
  const ids = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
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

/** Child links per node: fixed text by its text, and at most one value child and one tail child. */
class Trie {
  private textChildren: (Map<string, number> | undefined)[] = [undefined];
  private valueChild: number[] = [0];
  private tailChild: number[] = [0];
  step(from: number, p: Part): number {
    if (p.text !== null) {
      let children = this.textChildren[from];
      if (children === undefined) this.textChildren[from] = children = new Map();
      let n = children.get(p.text);
      if (n === undefined) children.set(p.text, (n = this.addNode()));
      return n;
    }
    const links = p.tail ? this.tailChild : this.valueChild;
    if (links[from] === 0) links[from] = this.addNode();
    return links[from];
  }
  private addNode(): number {
    this.textChildren.push(undefined);
    this.valueChild.push(0);
    this.tailChild.push(0);
    return this.valueChild.length - 1;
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
