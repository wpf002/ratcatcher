import assert from "node:assert/strict";
import { test } from "node:test";
import { fromLocalInput, isTimePreset, resolveRange, toLocalInput } from "./time-range.ts";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const NO_CUSTOM = { from: "", to: "" };

test("presets end now and reach back their span", () => {
  assert.deepEqual(resolveRange("1h", NOW, NO_CUSTOM), { from: "2026-12-17T11:00:00.000Z", to: "2026-12-17T12:00:00.000Z" });
  assert.deepEqual(resolveRange("any", NOW, NO_CUSTOM), {});
});

test("custom ranges pass through and may be open on either end", () => {
  assert.deepEqual(resolveRange("custom", NOW, { from: "2005-12-04T04:00:00.000Z", to: "" }), { from: "2005-12-04T04:00:00.000Z" });
  assert.ok(isTimePreset("7d"));
  assert.ok(!isTimePreset("2y"));
});

test("datetime-local values round-trip through ISO", () => {
  const local = "2026-03-01T09:30";
  assert.equal(toLocalInput(fromLocalInput(local)), local);
  assert.equal(fromLocalInput(""), "");
  assert.equal(toLocalInput("nonsense"), "");
});
