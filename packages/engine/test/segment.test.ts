import assert from "node:assert/strict";
import { test } from "node:test";
import { ArchiveError } from "../src/bytes.ts";
import { encodeSegment, Segment } from "../src/segment.ts";
import { naive, randomLog, rng, seal } from "./helpers.ts";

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
