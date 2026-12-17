import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultPoolSize } from "../src/pack-pool.ts";

const GB = 1024 ** 3;

test("the pack pool takes one worker per spare core when memory allows", () => {
  assert.equal(defaultPoolSize(10, 24 * GB), 9);
  assert.equal(defaultPoolSize(64, 512 * GB), 16);
});

test("the pack pool shrinks to fit half the memory, and never below one worker", () => {
  assert.equal(defaultPoolSize(10, 4 * GB), 5);
  assert.equal(defaultPoolSize(10, 256 * 1024 ** 2), 1);
  assert.equal(defaultPoolSize(1, 24 * GB), 1);
});
