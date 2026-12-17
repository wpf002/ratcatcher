import assert from "node:assert/strict";
import { test } from "node:test";
import { detectLevel } from "./log-level.ts";

test("detectLevel reads the first severity token", () => {
  assert.equal(detectLevel("2026-12-16T08:00:00.274Z ERROR [api-gw] upstream connection refused"), "error");
  assert.equal(detectLevel("2026-12-16T08:00:00.000Z INFO [auth] retry after error"), "info");
  assert.equal(detectLevel("level=warning msg=slow"), "warn");
  assert.equal(detectLevel("[trace] enter handler"), "debug");
  assert.equal(detectLevel("FATAL out of memory"), "error");
});

test("detectLevel ignores lines without a severity and partial words", () => {
  assert.equal(detectLevel("GET /v2/items 200 3ms"), null);
  assert.equal(detectLevel("information about errors"), null);
});
