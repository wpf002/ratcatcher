import { ArchiveError, ByteReader, ByteWriter, fromPlanes, toPlanes } from "./bytes.ts";
import { probeSize, StreamReader, StreamWriter } from "./streams.ts";

const CONST = 0;
const INT = 1;
const DELTA = 2;
const TEXT = 3;
const DICT = 4;
const SAME = 5;
const MAPPED = 6;

const CANONICAL = /^(?:0|[1-9][0-9]{0,14})$/;
const PADDED = /^[0-9]{1,15}$/;

const latin = (s: string) => Buffer.from(s, "latin1");

/** Which kinds of character a column holds: digit, lower, upper, anything else. */
function classMask(s: string): number {
  let m = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    m |= c >= 48 && c <= 57 ? 1 : c >= 97 && c <= 122 ? 2 : c >= 65 && c <= 90 ? 4 : 8;
  }
  return m;
}

export type Op = "exact" | "prefix" | "suffix" | "contains";

/** Summary kept beside each column so a search can rule it out without opening it. */
interface Stats {
  min: number;
  max: number;
  mask: number;
}

function statsOf(values: string[]): Stats {
  let min = Infinity;
  let max = 0;
  let mask = 0;
  for (const v of values) {
    if (v.length < min) min = v.length;
    if (v.length > max) max = v.length;
    if (mask !== 15) mask |= classMask(v);
  }
  return { min, max, mask };
}

interface DictInfo {
  col: number;
  ids: Uint32Array;
  card: number;
}

export class ColumnEncoder {
  private groups = new Map<string, { same: Map<string, { col: number; values: string[] }>; dicts: DictInfo[] }>();
  private head: ByteWriter;
  private streams: StreamWriter;
  private next = 0;

  constructor(head: ByteWriter, streams: StreamWriter) {
    this.head = head;
    this.streams = streams;
  }

  /** `users` is the list of templates feeding this column. Columns with equal users line up row for row. */
  add(values: string[], users: number[]): void {
    const { head, streams } = this;
    const col = this.next++;
    const n = values.length;

    const ids = new Uint32Array(n);
    const dict = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const v = values[i];
      let id = dict.get(v);
      if (id === undefined) dict.set(v, (id = dict.size));
      ids[i] = id;
    }
    if (dict.size === 1) {
      head.byte(CONST);
      head.str(values[0]);
      return;
    }

    const groupKey = users.join(",");
    let group = this.groups.get(groupKey);
    if (!group) this.groups.set(groupKey, (group = { same: new Map(), dicts: [] }));

    const sketch = `${dict.size}|${values[0]}|${values[n >> 1]}|${values[n - 1]}`;
    const twin = group.same.get(sketch);
    if (twin && twin.values.every((v, i) => v === values[i])) {
      head.byte(SAME);
      head.uint(twin.col);
      return;
    }
    if (!twin) group.same.set(sketch, { col, values });

    const stats = statsOf(values);
    const writeStats = () => {
      head.uint(stats.min);
      head.uint(stats.max - stats.min);
      head.byte(stats.mask);
    };

    const small = dict.size <= 65536 && dict.size * 2 <= n;
    const words = small ? latin([...dict.keys()].join("\n")) : null;
    if (small) {
      // If an earlier column already decides this one, store only the lookup table.
      for (const d of group.dicts) {
        if (d.card < dict.size) continue;
        const map = new Float64Array(d.card).fill(-1);
        let ok = true;
        for (let i = 0; i < n; i++) {
          const a = d.ids[i];
          if (map[a] < 0) map[a] = ids[i];
          else if (map[a] !== ids[i]) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        head.byte(MAPPED);
        head.uint(d.col);
        head.uint(dict.size);
        writeStats();
        head.uint(streams.add(words!));
        head.uint(streams.add(toPlanes(map)));
        return;
      }
    }

    let best = { size: Infinity, write: () => {} };
    const consider = (size: number, write: () => void) => {
      if (size < best.size) best = { size, write };
    };

    const text = latin(values.join("\n"));
    consider(probeSize(text), () => {
      head.byte(TEXT);
      writeStats();
      head.uint(streams.add(text));
    });

    const canonical = values.every((v) => CANONICAL.test(v));
    const pad = !canonical && stats.min === stats.max && values.every((v) => PADDED.test(v)) ? stats.min : 0;
    if (canonical || pad) {
      const nums = Float64Array.from(values, Number);
      let lo = Infinity;
      let hi = 0;
      for (const v of nums) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const plain = toPlanes(nums.map((v) => v - lo));
      const writeInt = (tag: number, buf: Buffer) => {
        head.byte(tag);
        head.byte(pad);
        head.uint(lo);
        head.uint(hi - lo);
        head.uint(streams.add(buf));
      };
      consider(probeSize(plain), () => writeInt(INT, plain));
      const zig = new Float64Array(n);
      for (let i = 1; i < n; i++) {
        const d = nums[i] - nums[i - 1];
        zig[i] = d >= 0 ? d * 2 : -d * 2 - 1;
      }
      // Row 0 is stored as its distance from the minimum, so every entry stays small.
      zig[0] = nums[0] - lo;
      const delta = toPlanes(zig);
      consider(probeSize(delta), () => writeInt(DELTA, delta));
    }

    if (small) {
      const idBuf = toPlanes(Float64Array.from(ids));
      consider(probeSize(words!) + probeSize(idBuf), () => {
        head.byte(DICT);
        head.uint(dict.size);
        writeStats();
        head.uint(streams.add(words!));
        head.uint(streams.add(idBuf));
      });
      group.dicts.push({ col, ids, card: dict.size });
      if (group.dicts.length > 24) group.dicts.shift();
    }
    // Ids are numbered by first appearance, so a MAPPED child can rebuild its parent's ids from
    // the parent's values whichever layout wins here.
    best.write();
  }
}

export interface Column {
  rows: number;
  get(row: number): string;
  /** Rows whose value satisfies the test, in order. */
  match(op: Op, text: string, fold: ((s: string) => string) | null): number[];
}

export function tester(op: Op, text: string, fold: ((s: string) => string) | null): (v: string) => boolean {
  const base: (v: string) => boolean =
    op === "exact"
      ? (v) => v === text
      : op === "prefix"
        ? (v) => v.startsWith(text)
        : op === "suffix"
          ? (v) => v.endsWith(text)
          : (v) => v.includes(text);
  return fold ? (v) => base(fold(v)) : base;
}

interface Desc {
  type: number;
  value: string;
  ref: number;
  card: number;
  pad: number;
  lo: number;
  hi: number;
  stats: Stats | null;
  a: number;
  b: number;
}

function splitText(buf: Buffer, n: number): string[] {
  const out = buf.toString("latin1").split("\n");
  if (out.length !== n) throw new ArchiveError("Damaged text column");
  return out;
}

function rowsWhere(n: number, test: (row: number) => boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (test(i)) out.push(i);
  return out;
}

export class ColumnDecoder {
  private descs: Desc[] = [];
  private open = new Map<number, Column>();
  private dictIds = new Map<number, Float64Array>();
  private rows: number[] = [];
  private streams!: StreamReader;

  /** Reads the column notes. Row counts aren't known until `attach`. */
  constructor(head: ByteReader, count: number) {
    for (let c = 0; c < count; c++) {
      const d: Desc = { type: head.byte(), value: "", ref: -1, card: 0, pad: 0, lo: 0, hi: 0, stats: null, a: 0, b: 0 };
      const readStats = () => {
        const min = head.uint();
        d.stats = { min, max: min + head.uint(), mask: head.byte() };
      };
      const readRef = () => {
        d.ref = head.uint();
        // Only earlier columns are allowed, which also rules out reference loops.
        if (d.ref >= c) throw new ArchiveError("Damaged column reference");
      };
      switch (d.type) {
        case CONST:
          d.value = head.str();
          break;
        case SAME:
          readRef();
          break;
        case INT:
        case DELTA:
          d.pad = head.byte();
          d.lo = head.uint();
          d.hi = d.lo + head.uint();
          d.a = head.uint();
          break;
        case TEXT:
          readStats();
          d.a = head.uint();
          break;
        case MAPPED:
          readRef();
        // falls through
        case DICT:
          d.card = head.uint();
          readStats();
          d.a = head.uint();
          d.b = head.uint();
          break;
        default:
          throw new ArchiveError(`Unknown column type ${d.type}`);
      }
      this.descs.push(d);
    }
  }

  attach(streams: StreamReader, rows: number[]): void {
    this.streams = streams;
    this.rows = rows;
    this.descs.forEach((d, c) => {
      if (d.ref >= 0 && rows[d.ref] !== rows[c]) throw new ArchiveError("Damaged column reference");
      if (d.card > rows[c]) throw new ArchiveError("Damaged dictionary size");
    });
  }

  /** False when the summary alone proves no value can match. Never opens a stream. */
  couldMatch(col: number, op: Op, text: string, folded: boolean): boolean {
    const d = this.descs[col];
    if (d.type === SAME) return this.couldMatch(d.ref, op, text, folded);
    if (d.type === CONST) return true;
    let { stats } = d;
    if (!stats) {
      const len = (v: number) => d.pad || String(v).length;
      stats = { min: len(d.lo), max: len(d.hi), mask: 1 };
      if (op === "exact" && CANONICAL.test(text) && (Number(text) < d.lo || Number(text) > d.hi)) return false;
    }
    if (text.length > stats.max || (op === "exact" && text.length < stats.min)) return false;
    const have = folded && stats.mask & 4 ? stats.mask | 2 : stats.mask;
    return (classMask(text) & ~have) === 0;
  }

  /** Ids by first appearance, matching how the encoder numbered them. */
  private idsOf(col: number): Float64Array {
    const known = this.dictIds.get(col);
    if (known) return known;
    const d = this.descs[col];
    let ids: Float64Array;
    if (d.type === DICT) ids = fromPlanes(this.streams.get(d.b), this.rows[col]);
    else {
      const c = this.get(col);
      const seen = new Map<string, number>();
      ids = new Float64Array(c.rows);
      for (let i = 0; i < c.rows; i++) {
        const v = c.get(i);
        let id = seen.get(v);
        if (id === undefined) seen.set(v, (id = seen.size));
        ids[i] = id;
      }
    }
    this.dictIds.set(col, ids);
    return ids;
  }

  get(col: number): Column {
    let c = this.open.get(col);
    if (!c) this.open.set(col, (c = this.load(col)));
    return c;
  }

  private load(col: number): Column {
    const d = this.descs[col];
    const n = this.rows[col];
    switch (d.type) {
      case SAME:
        return this.get(d.ref);
      case CONST:
        return {
          rows: n,
          get: () => d.value,
          match: (op, text, fold) => (tester(op, text, fold)(d.value) ? Array.from({ length: n }, (_, i) => i) : []),
        };
      case TEXT: {
        const vals = splitText(this.streams.get(d.a), n);
        return {
          rows: n,
          get: (i) => vals[i],
          match: (op, text, fold) => {
            const t = tester(op, text, fold);
            return rowsWhere(n, (i) => t(vals[i]));
          },
        };
      }
      case INT:
      case DELTA: {
        const nums = fromPlanes(this.streams.get(d.a), n);
        if (d.type === INT) for (let i = 0; i < n; i++) nums[i] += d.lo;
        else {
          nums[0] += d.lo;
          for (let i = 1; i < n; i++) {
            const z = nums[i];
            nums[i] = nums[i - 1] + (z % 2 === 0 ? z / 2 : -(z + 1) / 2);
          }
        }
        const show = d.pad ? (i: number) => String(nums[i]).padStart(d.pad, "0") : (i: number) => String(nums[i]);
        return {
          rows: n,
          get: show,
          match: (op, text, fold) => {
            if (op === "exact") {
              const valid = d.pad ? text.length === d.pad && PADDED.test(text) : CANONICAL.test(text);
              const want = Number(text);
              return valid ? rowsWhere(n, (i) => nums[i] === want) : [];
            }
            const t = tester(op, text, fold);
            return rowsWhere(n, (i) => t(show(i)));
          },
        };
      }
      default: {
        const words = splitText(this.streams.get(d.a), d.card);
        let ids: Float64Array;
        if (d.type === DICT) ids = this.idsOf(col);
        else {
          const parent = this.idsOf(d.ref);
          const table = this.streams.get(d.b);
          let card = 0;
          for (let i = 0; i < parent.length; i++) if (parent[i] >= card) card = parent[i] + 1;
          const map = fromPlanes(table, card);
          ids = new Float64Array(n);
          for (let i = 0; i < n; i++) ids[i] = map[parent[i]];
          this.dictIds.set(col, ids);
        }
        for (let i = 0; i < n; i++) if (!(ids[i] < words.length)) throw new ArchiveError("Damaged dictionary column");
        return {
          rows: n,
          get: (i) => words[ids[i]],
          match: (op, text, fold) => {
            const t = tester(op, text, fold);
            const hit = words.map(t);
            return hit.includes(true) ? rowsWhere(n, (i) => hit[ids[i]]) : [];
          },
        };
      }
    }
  }
}
