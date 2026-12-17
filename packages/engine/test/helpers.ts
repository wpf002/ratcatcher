import { encodeSegment, Segment } from "../src/segment.ts";
import type { Level } from "../src/streams.ts";

/** Small seeded generator so a failing case can be replayed. */
export function rng(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n) => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

export function seal(raw: Buffer, level: Level = "fast"): Segment {
  return new Segment(encodeSegment(raw, level), raw.length);
}

const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The obvious, slow answer that the engine has to agree with. */
export function naive(raw: Buffer, phrase: string, ignoreCase = false): number[] {
  const text = raw.toString("latin1");
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  const want = ignoreCase ? lower(phrase) : phrase;
  const out: number[] = [];
  lines.forEach((l, i) => {
    if ((ignoreCase ? lower(l) : l).includes(want)) out.push(i);
  });
  return out;
}

/** Random log text built to hit awkward paths: padding, huge numbers, control bytes, rare shapes. */
/** Lowercase UUID; `letters` biases toward pieces with no digit, which the engine must still treat as values. */
export function uuid(r: (n: number) => number, letters = false): string {
  const digits = letters ? "abcdef" : "0123456789abcdef";
  const piece = (n: number) => Array.from({ length: n }, () => digits[r(digits.length)]).join("");
  return [piece(8), piece(4), piece(4), piece(4), piece(12)].join("-");
}

export function randomLog(r: (n: number) => number, lines: number): Buffer {
  const pick = <T>(xs: T[]) => xs[r(xs.length)];
  const ids = Array.from({ length: 1 + r(6) }, (_, k) => uuid(r, k === 0));
  const users = ["root", "Alice", "bob", "Zo\xc3\xab", "svc7", "a", "deadbeef", "x1"];
  const value = () =>
    pick([
      () => String(r(10)),
      () => String(r(100000)),
      () => String(r(1000)).padStart(6, "0"),
      () => "9".repeat(1 + r(20)),
      () => "0".repeat(1 + r(4)),
      () => r(2 ** 31).toString(16),
      () => pick(ids),
      () => pick(ids).toUpperCase(),
      () => r(2 ** 31).toString(16).padStart(8, "0"),
      () => pick(users),
      () => pick(["", " ", "::", "\t", "\r", "\x11", "\x12", "\x12" + "0", "\x11" + "1", "\xff\xfe"]),
    ])();
  const shapes = Array.from({ length: 1 + r(6) }, () =>
    Array.from({ length: 1 + r(8) }, () => (r(3) ? pick(["INFO", "user=", " id ", "[", "] ", ".", "/", "Took", "ms", "\x12"]) : null)),
  );
  let t = 1000 + r(1e6);
  let out = "";
  for (let i = 0; i < lines; i++) {
    t += r(5);
    if (r(40) === 0) out += Array.from({ length: r(12) }, value).join(pick([" ", "", "-"]));
    else out += (r(5) ? `${t} ` : "") + pick(shapes).map((p) => p ?? value()).join("");
    if (i < lines - 1 || r(2)) out += "\n";
  }
  return Buffer.from(out, "latin1");
}
