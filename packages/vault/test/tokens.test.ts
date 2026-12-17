import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { TokenStore } from "../src/tokens.ts";

const freshStore = () => new TokenStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rat-tokens-")), "settings"));

test("a token verifies once created and never after it is revoked", () => {
  const store = freshStore();
  const { token, record } = store.create({ team: "payments", name: "vector prod", createdBy: "a@b.co" });
  assert.match(token, /^rat_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
  assert.equal(store.verify(token)?.team, "payments");
  assert.deepEqual(store.list(["payments"]).map((t) => t.id), [record.id]);
  assert.equal(store.revoke(record.id, ["other-team"]), null);
  assert.equal(store.revoke(record.id, ["payments"])?.id, record.id);
  assert.equal(store.verify(token), null);
});

test("wrong secrets, other ids and junk never verify, and the hash is never listed", () => {
  const store = freshStore();
  const { token } = store.create({ team: "payments", name: "t", createdBy: "x" });
  const flipped = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
  assert.equal(store.verify(flipped), null);
  assert.equal(store.verify(token.replace(/^rat_[0-9a-f]{12}/, "rat_000000000000")), null);
  for (const junk of ["", "Bearer x", token + "x", "rat_"]) assert.equal(store.verify(junk), null);
  assert.ok(!("sha256" in store.list(["payments"])[0]));
});
