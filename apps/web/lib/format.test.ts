import assert from "node:assert/strict";
import { test } from "node:test";
import { formatBytes, formatMs, formatPercent, formatRatio, formatRelative, formatUsd } from "./format.ts";
import { splitMatches } from "./highlight.ts";

test("formatBytes uses decimal units with sensible precision", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(999), "999 B");
  assert.equal(formatBytes(1500), "1.50 KB");
  assert.equal(formatBytes(20_787_271), "20.8 MB");
  assert.equal(formatBytes(664_467), "664 KB");
});

test("formatRatio, formatMs, formatPercent and formatUsd", () => {
  assert.equal(formatRatio(31.28), "31×");
  assert.equal(formatRatio(4.26), "4.3×");
  assert.equal(formatRatio(0), "0×");
  assert.equal(formatMs(0.4), "<1 ms");
  assert.equal(formatMs(38.6), "39 ms");
  assert.equal(formatMs(2345), "2.35 s");
  assert.equal(formatPercent(1, 2000), "<0.1%");
  assert.equal(formatPercent(21, 1000), "2.1%");
  assert.equal(formatPercent(1, 0), "0%");
  assert.equal(formatUsd(0.0437), "$0.04");
  assert.equal(formatUsd(1234.5), "$1,235");
});

test("formatRelative picks the nearest unit", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  assert.equal(formatRelative("2026-12-16T11:58:00Z", now), "2 minutes ago");
  assert.equal(formatRelative("2026-12-15T12:00:00Z", now), "yesterday");
});

test("splitMatches marks every occurrence and keeps the original casing", () => {
  assert.deepEqual(splitMatches("a ERROR b error", "error", true), [
    { text: "a ", match: false },
    { text: "ERROR", match: true },
    { text: " b ", match: false },
    { text: "error", match: true },
  ]);
  assert.deepEqual(splitMatches("ERROR", "error", false), [{ text: "ERROR", match: false }]);
  assert.deepEqual(splitMatches("aaaa", "aa", false), [
    { text: "aa", match: true },
    { text: "aa", match: true },
  ]);
});
