import { ArchiveError, ByteReader, ByteWriter, fromPlanes, toPlanes } from "./bytes.ts";
import { probeSize, StreamReader, StreamWriter } from "./streams.ts";
import { HEAD_WIDTH, type PoolLink, UUID_DIGITS, type UuidPool } from "./uuid-pool.ts";

const CONST = 0;
const INT = 1;
const DELTA = 2;
const TEXT = 3;
const DICT = 4;
const SAME = 5;
const MAPPED = 6;
/** TEXT, DICT and MAPPED again, with values stored as packed hex digits instead of text. */
const HEX_TEXT = 7;
const HEX_DICT = 8;
const HEX_MAPPED = 9;
/** Pooled UUIDs: the root column carries the block's UUID list, heads index it, slices read from it. */
const POOL_ROOT = 10;
const POOL_HEAD = 11;
const SLICE = 12;
const POOL_SPEC = UUID_DIGITS << 1;

/** Longest value packed as hex. Longer runs are rare and gain nothing over text. */
const MAX_HEX_WIDTH = 64;
const HEX_LOWER = /^[0-9a-f]+$/;
const HEX_UPPER = /^[0-9A-F]+$/;
const HEX_DIGITS = { lower: "0123456789abcdef", upper: "0123456789ABCDEF" } as const;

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

/**
 * When every value is hex of one width and one letter case, returns (width << 1) | upper, else 0.
 * Random IDs are hex, and as text each digit spends a byte on four bits of information.
 */
function hexSpec(values: string[]): number {
  const width = values[0]?.length ?? 0;
  if (width === 0 || width > MAX_HEX_WIDTH) return 0;
  let lower = true;
  let upper = true;
  for (const v of values) {
    if (v.length !== width) return 0;
    if (lower && !HEX_LOWER.test(v)) lower = false;
    if (upper && !HEX_UPPER.test(v)) upper = false;
    if (!lower && !upper) return 0;
  }
  return (width << 1) | (lower ? 0 : 1);
}

function hexWidth(spec: number): number {
  return spec >> 1;
}

export function packHex(values: string[], spec: number): Buffer {
  const width = hexWidth(spec);
  const per = (width + 1) >> 1;
  const out = Buffer.alloc(per * values.length);
  values.forEach((v, row) => {
    for (let i = 0; i < width; i++) {
      const c = v.charCodeAt(i);
      const nibble = c <= 57 ? c - 48 : (c | 32) - 87;
      out[row * per + (i >> 1)] |= i & 1 ? nibble : nibble << 4;
    }
  });
  return out;
}

export function unpackHex(buf: Buffer, n: number, spec: number): string[] {
  const width = hexWidth(spec);
  const per = (width + 1) >> 1;
  if (width === 0 || width > MAX_HEX_WIDTH || buf.length !== per * n) throw new ArchiveError("Damaged hex column");
  const digits = spec & 1 ? HEX_DIGITS.upper : HEX_DIGITS.lower;
  const out = new Array<string>(n);
  for (let row = 0; row < n; row++) {
    let v = "";
    for (let i = 0; i < width; i++) {
      const byte = buf[row * per + (i >> 1)];
      v += digits[i & 1 ? byte & 15 : byte >> 4];
    }
    out[row] = v;
  }
  return out;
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

function writeStats(head: ByteWriter, stats: Stats): void {
  head.uint(stats.min);
  head.uint(stats.max - stats.min);
  head.byte(stats.mask);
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
  private pool: UuidPool | null;
  private poolRoot = -1;

  constructor(head: ByteWriter, streams: StreamWriter, pool: UuidPool | null = null) {
    this.head = head;
    this.streams = streams;
    this.pool = pool;
  }

  private addPooled(col: number, values: string[], link: PoolLink, pool: UuidPool): void {
    const { head, streams } = this;
    if (link.kind === "slice") {
      head.byte(SLICE);
      head.uint(link.head);
      head.uint(link.offset);
      head.uint(link.width);
      writeStats(head, statsOf(values));
      return;
    }
    if (this.poolRoot < 0) {
      this.poolRoot = col;
      head.byte(POOL_ROOT);
      head.uint(pool.values.length);
      head.uint(streams.add(packHex(pool.values, POOL_SPEC)));
    } else {
      head.byte(POOL_HEAD);
      head.uint(this.poolRoot);
    }
    writeStats(head, statsOf(values));
    head.uint(streams.add(toPlanes(Float64Array.from(link.ids))));
  }

  /** `users` is the list of templates feeding this column. Columns with equal users line up row for row. */
  add(values: string[], users: number[]): void {
    const { head, streams } = this;
    const col = this.next++;
    const link = this.pool?.links.get(col);
    if (link && this.pool) {
      this.addPooled(col, values, link, this.pool);
      return;
    }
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
    const writeColumnStats = () => writeStats(head, stats);

    const small = dict.size <= 65536 && dict.size * 2 <= n;
    const wordList = small ? [...dict.keys()] : [];
    const wordHex = small ? hexSpec(wordList) : 0;
    const words = small ? (wordHex ? packHex(wordList, wordHex) : latin(wordList.join("\n"))) : null;
    const writeWordsTag = (plainTag: number, hexTag: number) => {
      head.byte(wordHex ? hexTag : plainTag);
      if (wordHex) head.uint(wordHex);
    };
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
        writeWordsTag(MAPPED, HEX_MAPPED);
        head.uint(d.col);
        head.uint(dict.size);
        writeColumnStats();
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
      writeColumnStats();
      head.uint(streams.add(text));
    });
    const textHex = hexSpec(values);
    if (textHex) {
      const packed = packHex(values, textHex);
      consider(probeSize(packed), () => {
        head.byte(HEX_TEXT);
        head.uint(textHex);
        writeColumnStats();
        head.uint(streams.add(packed));
      });
    }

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
        writeWordsTag(DICT, HEX_DICT);
        head.uint(dict.size);
        writeColumnStats();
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
  /** Hex spec for the packed types, 0 for text. */
  hex: number;
  /** For pooled heads, the column that carries the UUID list. */
  root: number;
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
      const d: Desc = { type: head.byte(), value: "", ref: -1, card: 0, pad: 0, lo: 0, hi: 0, stats: null, hex: 0, root: -1, a: 0, b: 0 };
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
        case POOL_ROOT:
          d.card = head.uint();
          d.b = head.uint();
          readStats();
          d.a = head.uint();
          break;
        case POOL_HEAD:
          d.root = head.uint();
          if (d.root >= c || this.descs[d.root].type !== POOL_ROOT) throw new ArchiveError("Damaged column reference");
          readStats();
          d.a = head.uint();
          break;
        case SLICE: {
          readRef();
          const base = this.descs[d.ref].type;
          d.lo = head.uint();
          d.hi = head.uint();
          if ((base !== POOL_ROOT && base !== POOL_HEAD) || d.lo + d.hi > UUID_DIGITS) throw new ArchiveError("Damaged column reference");
          readStats();
          break;
        }
        case HEX_TEXT:
          d.hex = head.uint();
        // falls through
        case TEXT:
          readStats();
          d.a = head.uint();
          break;
        case HEX_MAPPED:
          d.hex = head.uint();
        // falls through
        case MAPPED:
          readRef();
        // falls through
        case HEX_DICT:
          if (d.type === HEX_DICT) d.hex = head.uint();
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
      if (d.type !== POOL_ROOT && d.card > rows[c]) throw new ArchiveError("Damaged dictionary size");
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
    if (d.type === DICT || d.type === HEX_DICT) ids = fromPlanes(this.streams.get(d.b), this.rows[col]);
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

  private pools = new Map<number, string[]>();
  private uuids = new Map<number, (row: number) => string>();

  /** The block's UUID list, carried by the root column. */
  private poolOf(root: number): string[] {
    let pool = this.pools.get(root);
    if (!pool) {
      const d = this.descs[root];
      this.pools.set(root, (pool = unpackHex(this.streams.get(d.b), d.card, POOL_SPEC)));
    }
    return pool;
  }

  /** Each row's full UUID, for a pooled head column. */
  private uuidOf(col: number): (row: number) => string {
    let lookup = this.uuids.get(col);
    if (lookup) return lookup;
    const d = this.descs[col];
    const pool = this.poolOf(d.type === POOL_ROOT ? col : d.root);
    const ids = fromPlanes(this.streams.get(d.a), this.rows[col]);
    for (const id of ids) if (!(id < pool.length)) throw new ArchiveError("Damaged UUID column");
    lookup = (row) => pool[ids[row]];
    this.uuids.set(col, lookup);
    return lookup;
  }

  private derived(n: number, get: (row: number) => string): Column {
    return {
      rows: n,
      get,
      match: (op, text, fold) => {
        const t = tester(op, text, fold);
        return rowsWhere(n, (i) => t(get(i)));
      },
    };
  }

  private listOf(d: Desc, stream: number, n: number): string[] {
    const buf = this.streams.get(stream);
    return d.hex ? unpackHex(buf, n, d.hex) : splitText(buf, n);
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
      case POOL_ROOT:
      case POOL_HEAD: {
        const uuid = this.uuidOf(col);
        return this.derived(n, (i) => uuid(i).slice(0, HEAD_WIDTH));
      }
      case SLICE: {
        const uuid = this.uuidOf(d.ref);
        const end = d.lo + d.hi;
        return this.derived(n, (i) => uuid(i).slice(d.lo, end));
      }
      case CONST:
        return {
          rows: n,
          get: () => d.value,
          match: (op, text, fold) => (tester(op, text, fold)(d.value) ? Array.from({ length: n }, (_, i) => i) : []),
        };
      case TEXT:
      case HEX_TEXT: {
        const vals = this.listOf(d, d.a, n);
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
        const words = this.listOf(d, d.a, d.card);
        let ids: Float64Array;
        if (d.type === DICT || d.type === HEX_DICT) ids = this.idsOf(col);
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
