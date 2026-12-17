import assert from "node:assert/strict";
import { test } from "node:test";
import { ArchiveError } from "../src/bytes.ts";
import { encodeSegment, Segment } from "../src/segment.ts";
import { naive, randomLog, rng, seal, uuid } from "./helpers.ts";

const b = (s: string) => Buffer.from(s, "latin1");

test("awkward inputs come back byte for byte", () => {
  const cases = [
    "\n",
    "a",
    "\n\n\n",
    "no newline at end",
    "crlf line 1\r\ncrlf line 2\r\n",
    "\x11\n\x12\n\x12" + "0\n\x11" + "5\n\x12" + "1\n",
    "007\n008\n009\n010\n",
    "999999999999999999999999\n1\n2\n",
    "\x00\x01\x02binary\x00",
    "x ".repeat(5000) + "\nshort 1\n",
    Array.from({ length: 500 }, (_, i) => `t=${1e14 - i * 7e10} id=${i % 3} same=${i % 3}`).join("\n"),
    String.fromCharCode(...Array.from({ length: 256 }, (_, i) => i)).repeat(4),
  ];
  for (const c of cases) for (const level of ["fast", "default", "max"] as const) {
    assert.ok(seal(b(c), level).decode().equals(b(c)), JSON.stringify(c.slice(0, 40)));
    const forced = new Segment(encodeSegment(b(c), level, "structured"), c.length);
    assert.ok(forced.decode().equals(b(c)), `structured ${JSON.stringify(c.slice(0, 40))}`);
  }
});

test("random logs: round trip, search and line reads all match the slow way", () => {
  let structured = 0;
  let hits = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const r = rng(seed);
    const raw = randomLog(r, 1 + r(400));
    // Three in four go through the structured layout even when plain would be smaller.
    const layout = seed % 4 ? "structured" : "auto";
    const data = encodeSegment(raw, "fast", layout);
    const seg = new Segment(data, raw.length);
    assert.ok(seg.decode().equals(raw), `round trip, seed ${seed}`);
    if (seg.info().mode === "structured") structured++;
    const text = raw.toString("latin1");
    const all = text.split("\n");
    for (let q = 0; q < 25; q++) {
      const at = r(text.length);
      let phrase = text.slice(at, at + 1 + r(q < 15 ? 6 : 30)).split("\n")[0];
      if (r(6) === 0) phrase += String(r(10));
      if (!phrase) continue;
      const ignoreCase = r(3) === 0;
      const fresh = new Segment(data, raw.length);
      const got = fresh.search({ text: phrase, ignoreCase }).lines;
      assert.deepEqual(got, naive(raw, phrase, ignoreCase), `seed ${seed}, phrase ${JSON.stringify(phrase)}`);
      assert.deepEqual(fresh.readLines(got), got.map((i) => all[i]), `lines, seed ${seed}`);
      hits += got.length;
    }
  }
  // Guard against the test passing because nothing interesting was generated.
  assert.ok(structured > 200, `only ${structured} structured blocks`);
  assert.ok(hits > 5000, `only ${hits} hits`);
});

test("a damaged block raises ArchiveError and nothing else", () => {
  const r = rng(99);
  let caught = 0;
  for (let i = 0; i < 1500; i++) {
    const raw = randomLog(r, 60);
    const data = Buffer.from(encodeSegment(raw, "fast", i % 4 ? "structured" : "auto"));
    for (let k = 0; k <= r(3); k++) data[r(data.length)] ^= 1 << r(8);
    const cut = r(4) === 0 ? data.subarray(0, r(data.length)) : data;
    try {
      const seg = new Segment(cut, raw.length);
      seg.search({ text: "id 1", ignoreCase: false });
      seg.decode();
    } catch (err) {
      assert.ok(err instanceof ArchiveError, `${(err as Error).stack}`);
      caught++;
    }
  }
  assert.ok(caught > 500);
});

test("a search that can't match opens only the index", () => {
  const raw = b(Array.from({ length: 20000 }, (_, i) => `2026-12-16 level=INFO request ${i * 7919} done in ${i % 90}ms`).join("\n"));
  const seg = seal(raw, "default");
  assert.equal(seg.info().mode, "structured");
  const { count, opened } = seg.search({ text: "level=FATAL", ignoreCase: false });
  assert.equal(count, 0);
  assert.ok(opened < raw.length / 20, `opened ${opened} of ${raw.length}`);
});

test("UUIDs shared across patterns are stored once and stay searchable", () => {
  const r = rng(7);
  const ids = Array.from({ length: 400 }, (_, i) => uuid(r, i % 50 === 0));
  const shapes = [
    (id: string) => `INFO nova.compute [instance: ${id}] Took ${r(90)}.${r(99)} seconds to spawn`,
    (id: string) => `INFO nova.virt [instance: ${id}] VM Started (Lifecycle Event)`,
    (id: string) => `WARN nova.network req-${id} retry ${r(9)}`,
  ];
  const lines = Array.from({ length: 6000 }, (_, i) => shapes[i % 3](ids[r(ids.length)]));
  const raw = b(lines.join("\n"));
  const data = encodeSegment(raw, "default", "structured");
  const seg = new Segment(data, raw.length);
  assert.ok(seg.decode().equals(raw));
  // The floor is one 16-byte copy of each UUID plus a log2(400)-bit pick per line. A copy per
  // pattern, as before sharing, adds another 2 * 400 * 16 bytes on top.
  const floor = ids.length * 16 + (lines.length * Math.log2(ids.length)) / 8;
  const without = encodeSegment(b(lines.map((l) => l.replace(/[0-9a-f-]{36}/, "U")).join("\n")), "default", "structured");
  assert.ok(data.length - without.length < floor * 1.2, `UUIDs cost ${data.length - without.length} bytes`);
  for (const phrase of [ids[3], ids[0].slice(9, 18), `[instance: ${ids[50]}]`, ids[7].toUpperCase().slice(0, 13)]) {
    for (const ignoreCase of [false, true]) {
      const got = new Segment(data, raw.length).search({ text: phrase, ignoreCase }).lines;
      assert.deepEqual(got, naive(raw, phrase, ignoreCase), phrase);
    }
  }
});

test("upper-case, letter-only and back-to-back UUIDs stay values, so lines keep one pattern", () => {
  const r = rng(13);
  const letters = (n: number) => Array.from({ length: n }, () => "abcdef"[r(6)]).join("");
  const letterUuid = () => [8, 4, 4, 4, 12].map(letters).join("-");
  const lines = Array.from({ length: 3000 }, (_, i) => {
    const id = i % 2 ? letterUuid().toUpperCase() : letterUuid();
    return `job ${id}${letterUuid()} state done-ok`;
  });
  const raw = b(lines.join("\n") + "\n");
  const seg = new Segment(encodeSegment(raw, "fast", "structured"), raw.length);
  assert.ok(seg.decode().equals(raw));
  assert.equal(seg.info().templates, 1);
});

test("a field value or UUID check never looks across a line break", () => {
  const r = rng(17);
  const lines: string[] = [];
  for (let i = 0; i < 200; i++) {
    lines.push(`{"user":"`, `${["alice", "bob"][r(2)]}" ok`, `id ${["abcdefab", "fedcbafe"][r(2)]}`, "-dddd-eeee-ffff-abcdefabcdef x");
  }
  const raw = b(lines.join("\n") + "\n");
  const seg = new Segment(encodeSegment(raw, "fast", "structured"), raw.length);
  assert.ok(seg.decode().equals(raw));
  assert.equal(seg.info().templates, 6);
});

test("JSON logs with word values share a few patterns and search like grep", () => {
  const r = rng(11);
  const services = ["api", "checkout", "search", "auth"];
  const users = ["alice", "bob", "carol", "dave", "erin"];
  const lines = Array.from({ length: 4000 }, (_, i) =>
    JSON.stringify({ level: i % 9 ? "info" : "error", service: services[r(4)], user: users[r(5)], msg: "request done", ms: r(900) }),
  );
  const raw = b(lines.join("\n") + "\n");
  const data = encodeSegment(raw, "default", "structured");
  const seg = new Segment(data, raw.length);
  assert.ok(seg.decode().equals(raw));
  assert.ok(seg.info().templates <= 4, `${seg.info().templates} patterns`);
  for (const phrase of ['"service":"auth"', "carol", '"level":"error","service":"api"', "ALICE"]) {
    for (const ignoreCase of [false, true]) {
      const got = new Segment(data, raw.length).search({ text: phrase, ignoreCase }).lines;
      assert.deepEqual(got, naive(raw, phrase, ignoreCase), phrase);
    }
  }
});
