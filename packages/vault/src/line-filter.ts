/**
 * What a search keeps beyond its phrase: a time window and exact field values. Lines are latin1
 * strings straight from the engine, one character per byte.
 */

const ISO_TIME = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})([.,]\d{1,9})?(Z|[+-]\d{2}:?\d{2})?/;
const TIME_KEYS = ["timestamp", "@timestamp", "time", "ts", "date"] as const;
const EPOCH_SECONDS_BELOW = 1e11;
const MS_PER_SECOND = 1000;
const FIELD_KEY = /^[A-Za-z_@][\w.@-]{0,63}$/;
const MAX_FIELDS = 8;
/** A quoted run, or a run of anything but whitespace. */
const SEARCH_TERM = /"[^"]*"|\S+/g;
const unquote = (term: string) => (term.length >= 2 && term.startsWith('"') && term.endsWith('"') ? term.slice(1, -1) : term);

export interface FieldFilter {
  key: string;
  value: string;
}

export interface LineFilter {
  fromMs: number | null;
  toMs: number | null;
  fields: FieldFilter[];
  ignoreCase: boolean;
}

/** `+0530` style offsets, which Date.parse needs as `+05:30`. */
const COMPACT_OFFSET_LENGTH = 5;

/** Milliseconds since the epoch for an ISO 8601 time. A time with no zone is read as UTC. */
function isoMs(match: RegExpExecArray): number {
  const [, y, mo, d, h, mi, s, frac, zone] = match;
  const zoneText = zone === undefined || zone === "Z" ? "Z" : zone.length === COMPACT_OFFSET_LENGTH ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone;
  const fraction = frac ? `.${frac.slice(1, 4)}` : "";
  return Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}${fraction}${zoneText}`);
}

function parseObject(line: string): Record<string, unknown> | null {
  if (!line.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

function epochMs(value: number): number {
  return value < EPOCH_SECONDS_BELOW ? value * MS_PER_SECOND : value;
}

/** The line's own time: a JSON time field, else the first ISO 8601 time in the text. */
export function lineTime(line: string, object = parseObject(line)): number | null {
  if (object) {
    for (const key of TIME_KEYS) {
      const value = object[key];
      if (typeof value === "number" && Number.isFinite(value)) return epochMs(value);
      if (typeof value === "string") {
        const match = ISO_TIME.exec(value);
        if (match) return isoMs(match);
      }
    }
  }
  const match = ISO_TIME.exec(line);
  if (!match) return null;
  const ms = isoMs(match);
  return Number.isNaN(ms) ? null : ms;
}

function pathValue(object: Record<string, unknown>, path: string): unknown {
  let current: unknown = object;
  for (const part of path.split(".")) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** `http.status` is a key of its own (OTLP attributes are flat) or a path into nested objects. */
function jsonField(object: Record<string, unknown>, key: string): string | null {
  const value = Object.hasOwn(object, key) ? object[key] : pathValue(object, key);
  if (value === undefined || value === null || typeof value === "object") return null;
  return String(value);
}

/** The value of `key=value` in a logfmt line, quotes removed. */
function logfmtField(line: string, key: string): string | null {
  const marker = `${key}=`;
  for (let at = line.indexOf(marker); at >= 0; at = line.indexOf(marker, at + 1)) {
    if (at > 0 && !/\s/.test(line[at - 1])) continue;
    const start = at + marker.length;
    if (line[start] === '"') {
      const end = line.indexOf('"', start + 1);
      return end < 0 ? null : line.slice(start + 1, end);
    }
    const end = line.slice(start).search(/\s/);
    return end < 0 ? line.slice(start) : line.slice(start, start + end);
  }
  return null;
}

/** Where shippers put the original line: Vector's `message`, Fluent Bit's `log`, OTLP's `body`. */
const MESSAGE_KEYS = ["message", "log", "body"] as const;

/** A field of the line itself, else of the original line a shipper wrapped inside it. */
function fieldValue(text: string, object: Record<string, unknown> | null, key: string): string | null {
  if (!object) return logfmtField(text, key);
  const top = jsonField(object, key);
  if (top !== null) return top;
  for (const messageKey of MESSAGE_KEYS) {
    const inner = object[messageKey];
    if (typeof inner !== "string") continue;
    const innerObject = parseObject(inner);
    return innerObject ? jsonField(innerObject, key) : logfmtField(inner, key);
  }
  return null;
}

function sameValue(found: string | null, wanted: string, ignoreCase: boolean): boolean {
  if (found === null) return false;
  return ignoreCase ? found.toLowerCase() === wanted.toLowerCase() : found === wanted;
}

/** True when the line falls inside the window (or has no time) and every field matches. */
export function keepLine(text: string, filter: LineFilter): boolean {
  const object = filter.fields.length > 0 || filter.fromMs !== null || filter.toMs !== null ? parseObject(text) : null;
  for (const field of filter.fields) {
    if (!sameValue(fieldValue(text, object, field.key), field.value, filter.ignoreCase)) return false;
  }
  if (filter.fromMs === null && filter.toMs === null) return true;
  const at = lineTime(text, object);
  if (at === null) return true;
  return (filter.fromMs === null || at >= filter.fromMs) && (filter.toMs === null || at <= filter.toMs);
}

/**
 * Splits a search box into a phrase and field filters. `service=api` is a field filter;
 * everything else, in order, is the phrase. Quote a term ("a=b") to search it as text.
 */
export function parseSearchText(text: string): { phrase: string; fields: FieldFilter[] } {
  const fields: FieldFilter[] = [];
  const words: string[] = [];
  for (const [term] of text.matchAll(SEARCH_TERM)) {
    const eq = term.startsWith('"') ? -1 : term.indexOf("=");
    const key = term.slice(0, eq);
    const value = unquote(term.slice(eq + 1));
    if (eq > 0 && value !== "" && FIELD_KEY.test(key) && fields.length < MAX_FIELDS) fields.push({ key, value });
    else if (unquote(term) !== "") words.push(unquote(term));
  }
  return { phrase: words.join(" "), fields };
}
