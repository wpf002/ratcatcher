import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { AuditLog } from "../src/audit.ts";
import { isExpired, RetentionStore, retentionDays, sweepRetention } from "../src/retention.ts";
import { Vault } from "../src/vault.ts";

const DAY = 86_400_000;

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rat-retention-"));
  const settings = path.join(dataDir, "settings");
  const vault = new Vault({ dataDir, maxUploadBytes: 1 << 24 }, { onBackgroundError: (err) => assert.fail(String(err)) });
  return { vault, rules: new RetentionStore(settings), audit: new AuditLog(settings) };
}

const logAt = (iso: string) => Readable.from([Buffer.from(`${iso} INFO hello\n${iso} INFO again\n`)]);

test("stream rules override the team default, and no rule keeps forever", () => {
  const { rules } = setup();
  assert.equal(retentionDays(rules.get("t"), "api"), null);
  rules.set("t", { defaultDays: 30, streams: { audit: 2555 } });
  assert.equal(retentionDays(rules.get("t"), "api"), 30);
  assert.equal(retentionDays(rules.get("t"), "audit"), 2555);
  assert.throws(() => rules.set("t", { defaultDays: 0, streams: {} }));
});

test("expiry counts from the newest line, falling back to the upload time", () => {
  const base = { createdAt: "2026-01-10T00:00:00.000Z", lastAt: "2026-01-01T00:00:00.000Z" };
  const meta = base as Parameters<typeof isExpired>[0];
  assert.ok(!isExpired(meta, 30, Date.parse("2026-01-30T00:00:00Z")));
  assert.ok(isExpired(meta, 30, Date.parse("2026-02-01T00:00:00Z")));
  assert.ok(!isExpired({ ...meta, lastAt: null }, 30, Date.parse("2026-02-01T00:00:00Z")));
  assert.ok(!isExpired(meta, null, Date.parse("2099-01-01T00:00:00Z")));
});

test("a sweep deletes only expired archives and records each delete", async () => {
  const { vault, rules, audit } = setup();
  rules.set("default", { defaultDays: 7, streams: { keep: 365 } });
  const old = await vault.ingest(logAt("2026-01-01T00:00:00Z"), { name: "old.log", level: "fast" });
  const oldKept = await vault.ingest(logAt("2026-01-01T00:00:00Z"), { name: "kept.log", level: "fast", stream: "keep" });
  const fresh = await vault.ingest(logAt("2026-01-20T00:00:00Z"), { name: "fresh.log", level: "fast" });
  await vault.settled();
  const removed = await sweepRetention(vault, rules, audit, Date.parse("2026-01-21T00:00:00Z") + DAY);
  assert.deepEqual(removed, [old.id]);
  assert.deepEqual(vault.list().archives.map((a) => a.id).sort(), [oldKept.id, fresh.id].sort());
  const [entry] = audit.read(["default"]);
  assert.equal(entry.action, "retention.expire");
  assert.equal(entry.target, old.id);
  assert.equal(entry.actor, "system");
  assert.deepEqual(audit.read(["other"]), []);
});
