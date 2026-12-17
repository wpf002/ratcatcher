import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Spool } from "../src/spool.ts";
import { Vault } from "../src/vault.ts";

function setup(rollBytes = 1024 * 1024) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rat-spool-"));
  const vault = new Vault({ dataDir, maxUploadBytes: 64 * 1024 * 1024 }, { onBackgroundError: (err) => assert.fail(String(err)) });
  const config = { dir: path.join(dataDir, "spool"), rollBytes, rollMs: 60_000, level: "fast" as const };
  return { vault, config, spool: new Spool(vault, config) };
}

async function unpacked(vault: Vault, id: string): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of (await vault.originalStream(id)).stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

test("lines collect per stream and pack into one archive per stream when aged out", async () => {
  const { vault, spool } = setup();
  await spool.append("payments", "api", ["one", "two"]);
  await spool.append("payments", "worker", ["w1"]);
  await spool.append("payments", "api", ["three\nstill three"]);
  await spool.rollAged(Date.now() - 1);
  assert.equal(vault.list().archives.length, 0);
  await spool.flush();
  await vault.settled();
  const archives = vault.list().archives;
  const api = archives.find((a) => a.stream === "api");
  assert.equal(archives.length, 2);
  assert.equal(api?.team, "payments");
  assert.equal(await unpacked(vault, api?.id ?? ""), "one\ntwo\nthree still three\n");
});

test("a stream packs as soon as its file passes the size limit", async () => {
  const { vault, spool } = setup(2000);
  for (let i = 0; i < 50; i++) await spool.append("t", "s", [`line ${i} ${"x".repeat(40)}`]);
  await vault.settled();
  assert.ok(vault.list().archives.length >= 1);
});

test("files left by a stopped process are packed on recovery", async () => {
  const { vault, config, spool } = setup();
  await spool.append("t", "s", ["survives a crash"]);
  const restarted = new Spool(vault, config);
  assert.equal(await restarted.recover(), 1);
  await vault.settled();
  const [archive] = vault.list().archives;
  assert.equal(await unpacked(vault, archive.id), "survives a crash\n");
  await assert.rejects(spool.append("../x", "s", ["no"]));
});
