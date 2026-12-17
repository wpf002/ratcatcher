import type { Template } from "./templates.ts";

export const UUID_DIGITS = 32;
/** Width of the first piece, the one each pooled column group keys on. */
export const HEAD_WIDTH = 8;
/** Widths of the five dash-separated pieces of a UUID. */
const PIECE_WIDTHS = [HEAD_WIDTH, 4, 4, 4, 12] as const;
const LOWER_HEX = /^[0-9a-f]+$/;
/** Parts a UUID spans in a template: five value slots with a "-" between each pair. */
const RUN_PARTS = PIECE_WIDTHS.length * 2 - 1;

/**
 * How a column joins the block's shared UUID list. The first piece of each UUID holds the row's
 * index into the list; the other four pieces read their characters out of that row's UUID.
 */
export type PoolLink =
  | { kind: "head"; ids: Uint32Array }
  | { kind: "slice"; head: number; offset: number; width: number };

export interface UuidPool {
  /** Every distinct UUID in the block, dashes removed, in order of first use. */
  values: string[];
  links: Map<number, PoolLink>;
}

function runAt(parts: Template, p: number): boolean {
  if (p + RUN_PARTS > parts.length) return false;
  for (let k = 0; k < RUN_PARTS; k++) {
    const part = parts[p + k];
    if (k % 2 === 0 ? part.text !== null || part.tail || !part.word : part.text !== "-") return false;
  }
  return true;
}

/** Column runs that hold a UUID's five pieces. A column claimed twice, inconsistently, is left out. */
function uuidRuns(templates: Template[], slots: number[][]): number[][] {
  const runs = new Map<number, number[]>();
  const rejected = new Set<number>();
  templates.forEach((parts, t) => {
    const slotOfPart: number[] = [];
    let slot = 0;
    for (const part of parts) slotOfPart.push(part.text === null ? slot++ : -1);
    for (let p = 0; p < parts.length; p++) {
      if (!runAt(parts, p)) continue;
      const cols = PIECE_WIDTHS.map((_, k) => slots[t][slotOfPart[p + k * 2]]);
      const known = runs.get(cols[0]);
      if (known && known.some((c, k) => c !== cols[k])) rejected.add(cols[0]);
      else runs.set(cols[0], cols);
      p += RUN_PARTS - 1;
    }
  });
  const claimed = new Set<number>();
  const out: number[][] = [];
  for (const cols of [...runs.values()].sort((a, b) => a[0] - b[0])) {
    if (rejected.has(cols[0]) || cols.some((c) => claimed.has(c))) continue;
    cols.forEach((c) => claimed.add(c));
    out.push(cols);
  }
  return out;
}

function holdsUuids(cols: number[], values: string[][]): boolean {
  const rows = values[cols[0]].length;
  return cols.every((c, k) => {
    const list = values[c];
    return list.length === rows && list.every((v) => v.length === PIECE_WIDTHS[k] && LOWER_HEX.test(v));
  });
}

/**
 * Finds UUIDs that templates split into five columns and gives the block one shared list of them.
 * The same request or instance id shows up under many patterns, and without the shared list
 * each pattern's columns would store their own copy.
 */
export function buildUuidPool(templates: Template[], slots: number[][], values: string[][]): UuidPool | null {
  const index = new Map<string, number>();
  const links = new Map<number, PoolLink>();
  for (const cols of uuidRuns(templates, slots)) {
    if (!holdsUuids(cols, values)) continue;
    const rows = values[cols[0]].length;
    const ids = new Uint32Array(rows);
    for (let r = 0; r < rows; r++) {
      let uuid = "";
      for (const c of cols) uuid += values[c][r];
      let id = index.get(uuid);
      if (id === undefined) index.set(uuid, (id = index.size));
      ids[r] = id;
    }
    links.set(cols[0], { kind: "head", ids });
    let offset = PIECE_WIDTHS[0];
    for (let k = 1; k < cols.length; k++) {
      links.set(cols[k], { kind: "slice", head: cols[0], offset, width: PIECE_WIDTHS[k] });
      offset += PIECE_WIDTHS[k];
    }
  }
  if (links.size === 0) return null;
  return { values: [...index.keys()], links };
}

