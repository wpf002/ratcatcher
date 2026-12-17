import { ArchiveError, ByteReader, ByteWriter, fromPlanes, toPlanes } from "./bytes.ts";
import { ColumnDecoder, ColumnEncoder, type Op, tester } from "./columns.ts";
import { expand, type Level, probeSize, squeeze, StreamReader, StreamWriter } from "./streams.ts";
import { assignColumns, buildTemplates, decodeTemplate, encodeTemplate, indexLines, type Template } from "./templates.ts";
import { foldAscii, type Token, tokenize, WORD } from "./tokenize.ts";
import { buildUuidPool } from "./uuid-pool.ts";

const PLAIN = 0;
const STRUCTURED = 1;

export interface Query {
  text: string;
  ignoreCase: boolean;
}
export interface Hits {
  count: number;
  /** Line indexes inside the segment, ascending. */
  lines: number[];
  /** Bytes decompressed to answer the question. */
  opened: number;
}
export interface SegmentInfo {
  mode: "plain" | "structured";
  templates: number;
  columns: number;
}

function wrap(mode: number, head: Buffer, body: Buffer, level: Level): Buffer {
  const { codec, data } = squeeze(head, level);
  const w = new ByteWriter();
  w.byte(mode);
  w.uint(head.length);
  w.byte(codec);
  w.uint(data.length);
  return Buffer.concat([w.done(), data, body]);
}

/**
 * Compress one block of whole lines. Keeps whichever layout comes out smaller, unless
 * `layout` forces the structured one (the tests use that to reach it every time).
 */
export function encodeSegment(raw: Buffer, level: Level, layout: "auto" | "structured" = "auto"): Buffer {
  if (layout === "structured") return encodeStructured(raw, level);
  const plain = () => {
    const { codec, data } = squeeze(raw, level);
    const head = new ByteWriter();
    head.byte(codec);
    return wrap(PLAIN, head.done(), data, level);
  };
  // Binary data has no line structure worth looking for.
  if (raw.subarray(0, 65536).includes(0)) return plain();
  const structured = encodeStructured(raw, level);
  // The slow codecs gain about 25% over the quick probe, so a clear win needs no second attempt.
  if (structured.length < probeSize(raw) * 0.6) return structured;
  const p = plain();
  return structured.length < p.length ? structured : p;
}

function encodeStructured(raw: Buffer, level: Level): Buffer {
  const text = raw.toString("latin1");
  const endsNl = text.endsWith("\n");
  const lines = indexLines(text, endsNl ? text.length - 1 : text.length);
  const lineCount = lines.starts.length - 1;
  const { templates, ids } = buildTemplates(lines);
  const { slots, users } = assignColumns(templates);

  const values: string[][] = users.map(() => []);
  for (let i = 0; i < lineCount; i++) {
    const parts = templates[ids[i]];
    const cols = slots[ids[i]];
    const lineEnd = lines.starts[i + 1] - 1;
    let at = lines.starts[i];
    for (let p = 0, s = 0; s < cols.length; p++) {
      const { text: fixed, tail } = parts[p];
      if (fixed !== null) {
        at += fixed.length;
        continue;
      }
      const start = at;
      if (tail) at = lineEnd;
      else while (at < lineEnd && WORD[text.charCodeAt(at)]) at++;
      values[cols[s++]].push(text.slice(start, at));
    }
  }

  const head = new ByteWriter();
  const streams = new StreamWriter(level);
  head.byte(endsNl ? 1 : 0);
  head.uint(lineCount);
  head.uint(templates.length);
  head.str(templates.map(encodeTemplate).join("\n"));
  head.uint(streams.add(toPlanes(Float64Array.from(ids))));
  const enc = new ColumnEncoder(head, streams, buildUuidPool(templates, slots, values));
  for (let c = 0; c < values.length; c++) enc.add(values[c], users[c]);
  const body = streams.finish(head);
  return wrap(STRUCTURED, head.done(), body, level);
}

interface Condition {
  col: number;
  op: Op;
  text: string;
}

export class Segment {
  private rawLen: number;
  private mode: number;
  private headBuf: Buffer;
  private body: Buffer;
  private s: ReturnType<Segment["parse"]> | null = null;

  constructor(data: Buffer, rawLen: number) {
    this.rawLen = rawLen;
    const r = new ByteReader(data);
    this.mode = r.byte();
    if (this.mode !== PLAIN && this.mode !== STRUCTURED) throw new ArchiveError("Unknown block type");
    // Headers hold templates and column notes. Allow slack for tiny blocks.
    const headLen = r.count(rawLen * 8 + 65536, "header size");
    const codec = r.byte();
    this.headBuf = expand(codec, r.take(r.uint()), headLen);
    this.body = data.subarray(r.pos);
  }

  private parse() {
    const head = new ByteReader(this.headBuf);
    const endsNl = head.byte() === 1;
    const count = head.count(this.rawLen + 1, "line count");
    const nTemplates = head.count(count, "template count");
    const templates = head.str().split("\n").map(decodeTemplate);
    if (templates.length !== nTemplates) throw new ArchiveError("Damaged template list");
    const { slots, users } = assignColumns(templates);
    const idStream = head.uint();
    const columns = new ColumnDecoder(head, users.length);
    const streams = new StreamReader(head, this.body, this.rawLen * 8 + 65536);
    const ids = fromPlanes(streams.get(idStream), count);
    const perTemplate = new Array<number>(templates.length).fill(0);
    for (let i = 0; i < count; i++) {
      if (!(ids[i] < templates.length)) throw new ArchiveError("Damaged line list");
      perTemplate[ids[i]]++;
    }
    const rows = users.map((u) => u.reduce((n, t) => n + perTemplate[t], 0));
    columns.attach(streams, rows);
    return { endsNl, count, templates, slots, users, ids, perTemplate, columns, streams };
  }
  private get st() {
    return (this.s ??= this.parse());
  }

  info(): SegmentInfo {
    if (this.mode === PLAIN) return { mode: "plain", templates: 0, columns: 0 };
    return { mode: "structured", templates: this.st.templates.length, columns: this.st.users.length };
  }

  private plainBytes(): Buffer {
    return expand(this.headBuf[0], this.body, this.rawLen);
  }

  /** The original bytes. */
  decode(): Buffer {
    if (this.mode === PLAIN) return this.plainBytes();
    const { endsNl, count, templates, slots, users, ids, columns } = this.st;
    const out = Buffer.allocUnsafe(this.rawLen);
    let at = 0;
    const cols = users.map((_, c) => columns.get(c));
    const cursor = new Uint32Array(cols.length);
    const put = (s: string) => {
      if (at + s.length > out.length) throw new ArchiveError("Block is larger than it should be");
      if (s.length < 24) for (let i = 0; i < s.length; i++) out[at++] = s.charCodeAt(i);
      else at += out.write(s, at, "latin1");
    };
    // Join neighbouring fixed parts once per template.
    const pieces = templates.map(fixedPieces);
    for (let i = 0; i < count; i++) {
      const t = ids[i];
      const fixed = pieces[t];
      const sl = slots[t];
      put(fixed[0]);
      for (let k = 0; k < sl.length; k++) {
        const c = sl[k];
        put(cols[c].get(cursor[c]++));
        put(fixed[k + 1]);
      }
      if (i < count - 1 || endsNl) put("\n");
    }
    if (at !== out.length) throw new ArchiveError("Block is smaller than it should be");
    return out;
  }

  private linesOf = new Map<number, Int32Array>();
  /** Line index of every row in a column. */
  private lineMap(col: number): Int32Array {
    let m = this.linesOf.get(col);
    if (m) return m;
    const { ids, users, perTemplate, count } = this.st;
    const uses = new Uint8Array(perTemplate.length);
    let n = 0;
    for (const t of users[col]) {
      uses[t] = 1;
      n += perTemplate[t];
    }
    m = new Int32Array(n);
    for (let i = 0, k = 0; i < count; i++) if (uses[ids[i]]) m[k++] = i;
    this.linesOf.set(col, m);
    return m;
  }

  /** Every way the phrase can sit on a template. An empty list of conditions means "always". */
  private placements(t: Template, slots: number[], q: Token[], text: string, fold: boolean): Condition[][] {
    const { columns } = this.st;
    const folder = fold ? foldAscii : null;
    const out: Condition[][] = [];
    const last = q.length - 1;
    const slotAt: number[] = [];
    for (let p = 0, s = 0; p < t.length; p++) slotAt.push(t[p].text === null ? slots[s++] : -1);

    for (let k = 0; k < t.length; k++) {
      const conds: Condition[] = [];
      let rest = text;
      let fits = true;
      for (let j = 0; j <= last && fits; j++) {
        const part = t[k + j];
        if (!part) {
          fits = false;
          break;
        }
        if (part.tail) {
          // The tail takes whatever is left of the phrase.
          const op: Op = j === 0 ? "contains" : "prefix";
          fits = columns.couldMatch(slotAt[k + j], op, rest, fold);
          conds.push({ col: slotAt[k + j], op, text: rest });
          break;
        }
        const tok = q[j];
        const op: Op = last === 0 ? "contains" : j === 0 ? "suffix" : j === last ? "prefix" : "exact";
        if (part.word !== tok.word) fits = false;
        else if (part.text !== null) fits = tester(op, tok.text, folder)(part.text);
        else {
          fits = columns.couldMatch(slotAt[k + j], op, tok.text, fold);
          conds.push({ col: slotAt[k + j], op, text: tok.text });
        }
        rest = rest.slice(tok.text.length);
      }
      if (!fits) continue;
      if (conds.length === 0) return [[]];
      out.push(conds);
    }
    return out;
  }

  /** Find lines containing the phrase without rebuilding any line. */
  search(query: Query): Hits {
    const fold = query.ignoreCase;
    const text = fold ? foldAscii(query.text) : query.text;
    if (this.mode === PLAIN) return searchText(this.plainBytes(), text, fold, this.rawLen);

    const { templates, slots, ids, perTemplate, columns, streams, count } = this.st;
    const q = tokenize(text);
    const hit = new Uint8Array(count);
    const whole = new Uint8Array(templates.length);
    let anyWhole = false;
    const cache = new Map<string, Int32Array>();
    const linesFor = (c: Condition): Int32Array => {
      const key = `${c.col}|${c.op}|${c.text}`;
      let r = cache.get(key);
      if (!r) {
        const rows = columns.get(c.col).match(c.op, c.text, fold ? foldAscii : null);
        const map = rows.length ? this.lineMap(c.col) : null;
        r = Int32Array.from(rows, (row) => map![row]);
        cache.set(key, r);
      }
      return r;
    };

    for (let t = 0; t < templates.length; t++) {
      if (perTemplate[t] === 0) continue;
      for (const conds of this.placements(templates[t], slots[t], q, text, fold)) {
        if (conds.length === 0) {
          whole[t] = 1;
          anyWhole = true;
          break;
        }
        // Longest fragment first: it's the one most likely to rule everything out early.
        conds.sort((a, b) => b.text.length - a.text.length);
        let found = linesFor(conds[0]);
        for (let i = 1; i < conds.length && found.length; i++) found = intersect(found, linesFor(conds[i]));
        // Shared columns also hold rows from other templates.
        for (const line of found) if (ids[line] === t) hit[line] = 1;
      }
    }
    const lines: number[] = [];
    for (let i = 0; i < count; i++) if (hit[i] || (anyWhole && whole[ids[i]])) lines.push(i);
    return { count: lines.length, lines, opened: streams.opened + this.headBuf.length };
  }

  /** Rebuild only the given lines (ascending). */
  readLines(wanted: number[]): string[] {
    if (wanted.length === 0) return [];
    if (this.mode === PLAIN) {
      const buf = this.plainBytes();
      const out: string[] = [];
      let line = 0;
      let at = 0;
      for (const w of wanted) {
        while (line < w) {
          at = buf.indexOf(10, at) + 1;
          line++;
        }
        const end = buf.indexOf(10, at);
        out.push(buf.toString("latin1", at, end < 0 ? buf.length : end));
      }
      return out;
    }
    const { templates, slots, ids, columns } = this.st;
    const pieces = new Map<number, string[]>();
    return wanted.map((line) => {
      const t = ids[line];
      let fixed = pieces.get(t);
      if (!fixed) pieces.set(t, (fixed = fixedPieces(templates[t])));
      let s = fixed[0];
      slots[t].forEach((c, k) => {
        s += columns.get(c).get(rowOf(this.lineMap(c), line)) + fixed[k + 1];
      });
      return s;
    });
  }
}

/** Fixed text before, between and after the slots. */
function fixedPieces(t: Template): string[] {
  const out = [""];
  for (const p of t) {
    if (p.text === null) out.push("");
    else out[out.length - 1] += p.text;
  }
  return out;
}

function rowOf(map: Int32Array, line: number): number {
  let lo = 0;
  let hi = map.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (map[mid] < line) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function intersect(a: Int32Array, b: Int32Array): Int32Array {
  const out = new Int32Array(Math.min(a.length, b.length));
  let n = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      out[n++] = a[i++];
      j++;
    } else if (a[i] < b[j]) i++;
    else j++;
  }
  return out.subarray(0, n);
}

function searchText(buf: Buffer, text: string, fold: boolean, opened: number): Hits {
  let hay = buf;
  if (fold) {
    hay = Buffer.from(buf);
    for (let i = 0; i < hay.length; i++) if (hay[i] >= 65 && hay[i] <= 90) hay[i] += 32;
  }
  const needle = Buffer.from(text, "latin1");
  const lines: number[] = [];
  let line = 0;
  let at = 0;
  for (let hit = hay.indexOf(needle); hit >= 0; ) {
    for (let nl = hay.indexOf(10, at); nl >= 0 && nl < hit; nl = hay.indexOf(10, at)) {
      line++;
      at = nl + 1;
    }
    lines.push(line);
    const end = hay.indexOf(10, hit);
    if (end < 0) break;
    hit = hay.indexOf(needle, end + 1);
  }
  return { count: lines.length, lines, opened };
}
