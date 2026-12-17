import assert from "node:assert/strict";
import { test } from "node:test";
import { clientAddress, createRateLimiter } from "./rate-limit.ts";

test("allows the limit per window per key, then resets", () => {
  const allow = createRateLimiter({ limit: 2, windowMs: 1000 });
  assert.deepEqual([allow("a", 0), allow("a", 10), allow("a", 20), allow("b", 20)], [true, true, false, true]);
  assert.equal(allow("a", 1000), true);
});

test("client address comes from the first forwarded hop", () => {
  assert.equal(clientAddress(new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" })), "203.0.113.9");
  assert.equal(clientAddress(new Headers()), "unknown");
});
