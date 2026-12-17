import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { loadVaultConfig } from "../src/config.ts";
import { createExclusive } from "../src/exclusive.ts";
import { keepLine, lineTime, parseSearchText } from "../src/line-filter.ts";
import { cleanName, isArchiveId } from "../src/meta.ts";
import { archiveWeissman, compressionRatio, summarize, weissmanScore } from "../src/score.ts";
import { searchQuerySchema, searchVault } from "../src/search.ts";
import { Vault, VaultError } from "../src/vault.ts";

function sampleLog(lines: number): string {
  const levels = ["INFO", "WARN", "ERROR"];
  let out = "";
  for (let i = 0; i < lines; i++) {
    const level = levels[i % 7 === 0 ? 2 : i % 3 === 0 ? 1 : 0];
    out += `2026-12-16T10:${String(i % 60).padStart(2, "0")}:00Z ${level} api request id=${1000 + i} path=/v1/users/${i % 40} took=${(i * 7) % 300}ms\n`;
  }
  return out;
}

function freshVault(maxUploadBytes = 64 * 1024 * 1024): { vault: Vault; dir: string; errors: unknown[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rat-vault-"));
  const errors: unknown[] = [];
  const vault = new Vault({ dataDir: dir, maxUploadBytes }, { onBackgroundError: (err) => errors.push(err) });
  return { vault, dir, errors };
}

const fromText = (text: string) => Readable.from([Buffer.from(text)]);
const PLACEMENT = { stream: "uploads", team: "default", firstAt: null, lastAt: null, replicated: false };

test("ingest stores an archive that unpacks to the uploaded bytes", async () => {
  const { vault, dir, errors } = freshVault();
  const text = sampleLog(5000);
  const meta = await vault.ingest(fromText(text), { name: "api.log", level: "fast" });

  assert.equal(meta.rawBytes, Buffer.byteLength(text));
  assert.equal(meta.lines, 5000);
  assert.ok(meta.packedBytes < meta.rawBytes / 5, `packed ${meta.packedBytes} of ${meta.rawBytes}`);
  assert.equal(meta.baselines, null);
  assert.equal(vault.isMeasuring(meta.id), true);

  await vault.settled();
  const measured = vault.get(meta.id).baselines;
  assert.ok(measured && measured.gzip.bytes > meta.packedBytes && measured.zstd.bytes > meta.packedBytes);
  assert.equal(vault.isMeasuring(meta.id), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, ".incoming")), []);
  assert.deepEqual(errors, []);

  const chunks: Buffer[] = [];
  for await (const chunk of (await vault.originalStream(meta.id)).stream) chunks.push(chunk as Buffer);
  assert.equal(Buffer.concat(chunks).toString(), text);
  assert.equal((await vault.verify(meta.id)).ok, true);
  assert.deepEqual(vault.list().archives.map((a) => a.id), [meta.id]);
});

test("details report every block with its layout", async () => {
  const { vault } = freshVault();
  const meta = await vault.ingest(fromText(sampleLog(2000)), { name: "a.log", level: "fast" });
  const details = (await vault.details(meta.id));
  assert.equal(details.blocks.length, 1);
  assert.equal(details.blocks[0].rawBytes, meta.rawBytes);
  assert.equal(details.blocks[0].info.mode, "structured");
  assert.match(details.sha256, /^[0-9a-f]{64}$/);
});

test("uploads over the limit are refused and leave nothing behind", async () => {
  const { vault, dir } = freshVault(1024);
  await assert.rejects(
    vault.ingest(fromText(sampleLog(200)), { name: "big.log", level: "fast" }),
    (err: unknown) => err instanceof VaultError && err.code === "too_large",
  );
  assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.startsWith(".")), []);
  assert.deepEqual(fs.readdirSync(path.join(dir, ".incoming")), []);
});

test("an empty upload is refused", async () => {
  const { vault } = freshVault();
  await assert.rejects(
    vault.ingest(Readable.from([]), { name: "empty.log", level: "fast" }),
    (err: unknown) => err instanceof VaultError && err.code === "invalid",
  );
});

test("ids outside the UUID shape never reach the file system", () => {
  const { vault } = freshVault();
  for (const id of ["../etc/passwd", "", "abc", "00000000-0000-0000-0000-00000000000g"]) {
    assert.throws(() => vault.get(id), (err: unknown) => err instanceof VaultError && err.code === "not_found");
  }
  assert.equal(isArchiveId("3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b"), true);
});

test("search returns matching lines with line numbers and opens less than the whole archive", async () => {
  const { vault } = freshVault();
  const text = sampleLog(20000);
  const meta = await vault.ingest(fromText(text), { name: "api.log", level: "fast" });
  const result = await searchVault(vault, searchQuerySchema.parse({ phrase: "id=1777 ", limit: 50 }));

  const expected = text.split("\n").findIndex((l) => l.includes("id=1777 ")) + 1;
  assert.deepEqual(result.hits.map((h) => h.line), [expected]);
  assert.equal(result.hits[0].archiveId, meta.id);
  assert.ok(result.openedBytes < meta.rawBytes, `opened ${result.openedBytes} of ${meta.rawBytes}`);
  assert.equal(result.truncated, false);
});

test("search honours ignore case and the hit limit", async () => {
  const { vault } = freshVault();
  await vault.ingest(fromText(sampleLog(3000)), { name: "a.log", level: "fast" });
  const exact = await searchVault(vault, searchQuerySchema.parse({ phrase: "error", limit: 5000 }));
  const folded = await searchVault(vault, searchQuerySchema.parse({ phrase: "error", ignoreCase: true, limit: 5000 }));
  const capped = await searchVault(vault, searchQuerySchema.parse({ phrase: "INFO", limit: 10 }));
  assert.equal(exact.hits.length, 0);
  assert.equal(folded.hits.length, Math.ceil(3000 / 7));
  assert.equal(capped.hits.length, 10);
  assert.equal(capped.truncated, true);
});

test("search queries reject phrases that span lines and unknown fields", () => {
  assert.equal(searchQuerySchema.safeParse({ phrase: "a\nb" }).success, false);
  assert.equal(searchQuerySchema.safeParse({ phrase: "" }).success, false);
  assert.equal(searchQuerySchema.safeParse({ phrase: "ok", extra: 1 }).success, false);
});

test("remove deletes the archive and its metadata, even while baselines are measured", async () => {
  const { vault, errors } = freshVault();
  const meta = await vault.ingest(fromText(sampleLog(100)), { name: "a.log", level: "fast" });
  await vault.remove(meta.id);
  await vault.settled();
  assert.deepEqual(errors, []);
  assert.deepEqual(vault.list().archives, []);
  await assert.rejects(vault.remove(meta.id), (err: unknown) => err instanceof VaultError);
});

test("damaged metadata is listed as unreadable", async () => {
  const { vault, dir } = freshVault();
  const meta = await vault.ingest(fromText(sampleLog(100)), { name: "a.log", level: "fast" });
  await vault.settled();
  fs.writeFileSync(path.join(dir, `${meta.id}.json`), "{not json");
  assert.deepEqual(vault.list(), { archives: [], unreadable: [`${meta.id}.json`] });
});

test("cleanName keeps the last path segment and strips control characters", () => {
  assert.equal(cleanName("../../var/log/app.log"), "app.log");
  assert.equal(cleanName("C:\\logs\\win.log"), "win.log");
  assert.equal(cleanName("bad\u0007name.log"), "badname.log");
  assert.equal(cleanName("   "), "untitled.log");
});

test("weissman score is 1 against itself and rises with a better ratio at equal time", () => {
  assert.equal(weissmanScore({ ratio: 10, baselineRatio: 10, ms: 50, baselineMs: 50 }), 1);
  assert.equal(weissmanScore({ ratio: 20, baselineRatio: 10, ms: 50, baselineMs: 50 }), 2);
  assert.ok(weissmanScore({ ratio: 10, baselineRatio: 10, ms: 500, baselineMs: 50 }) < 1);
});

test("a new vault clears uploads left behind by a stopped process", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rat-vault-"));
  fs.mkdirSync(path.join(dir, ".incoming"));
  fs.writeFileSync(path.join(dir, ".incoming", "orphan.log"), "x");
  new Vault({ dataDir: dir, maxUploadBytes: 1024 }, { onBackgroundError: () => assert.fail("no background work") });
  assert.deepEqual(fs.readdirSync(path.join(dir, ".incoming")), []);
});

test("archives without baselines have no Weissman score and stay out of the like-for-like totals", () => {
  const meta = {
    id: "a",
    name: "a",
    ...PLACEMENT,
    createdAt: "2026-12-16T00:00:00.000Z",
    level: "default" as const,
    rawBytes: 1000,
    packedBytes: 100,
    lines: 1,
    packMs: 1,
    baselines: null,
  };
  assert.equal(archiveWeissman(meta), null);
  assert.deepEqual(summarize([meta]).measured, { archives: 0, rawBytes: 0, packedBytes: 0, gzipBytes: 0, zstdBytes: 0 });
  assert.equal(summarize([meta]).ratio, 10);
});

test("summarize totals sizes and prices the saved bytes", () => {
  const base = {
    ...PLACEMENT,
    createdAt: "2026-12-16T00:00:00.000Z",
    level: "default" as const,
    lines: 10,
    packMs: 1,
    baselines: { gzip: { bytes: 100, ms: 1 }, zstd: { bytes: 80, ms: 1 } },
  };
  const summary = summarize([
    { ...base, id: "a", name: "a", rawBytes: 1e9, packedBytes: 5e7 },
    { ...base, id: "b", name: "b", rawBytes: 1e9, packedBytes: 5e7 },
  ]);
  assert.equal(summary.rawBytes, 2e9);
  assert.equal(summary.ratio, compressionRatio(2e9, 1e8));
  assert.equal(summary.savedBytes, 1.9e9);
  assert.deepEqual(summary.measured, { archives: 2, rawBytes: 2e9, packedBytes: 1e8, gzipBytes: 200, zstdBytes: 160 });
  assert.ok(Math.abs(summary.savedPerMonthUsd - 1.9 * 0.023) < 1e-9);
  assert.equal(summarize([]).ratio, 0);
});

test("config resolves the data folder and rejects a bad upload limit", () => {
  assert.equal(loadVaultConfig({ RAT_DATA_DIR: "/tmp/x" }).dataDir, "/tmp/x");
  assert.equal(loadVaultConfig({ RAT_MAX_UPLOAD_MB: "2" }).maxUploadBytes, 2 * 1024 * 1024);
  assert.throws(() => loadVaultConfig({ RAT_MAX_UPLOAD_MB: "-1" }), /Invalid vault configuration/);
});

test("S3 settings come from the environment, and blank values mean unset", () => {
  const blank = loadVaultConfig({ RAT_S3_BUCKET: "", RAT_S3_ENDPOINT: "", RAT_CACHE_MB: "" });
  assert.equal(blank.s3, null);
  assert.equal(blank.cacheBytes, 10240 * 1024 * 1024);
  const minio = loadVaultConfig({
    RAT_S3_BUCKET: "rat-archives",
    RAT_S3_ENDPOINT: "http://127.0.0.1:9100",
    RAT_S3_FORCE_PATH_STYLE: "true",
    RAT_S3_PREFIX: "logs/",
  });
  assert.deepEqual(minio.s3, {
    bucket: "rat-archives",
    region: "us-east-1",
    prefix: "logs/",
    endpoint: "http://127.0.0.1:9100",
    forcePathStyle: true,
  });
  assert.throws(() => loadVaultConfig({ RAT_S3_BUCKET: "b", RAT_S3_PREFIX: "logs" }), /RAT_S3_PREFIX|RAT_S3_BUCKET/);
});

test("timed jobs never overlap, and a failed job does not block the next", async () => {
  const exclusive = createExclusive();
  const log: string[] = [];
  const job = (name: string, ms: number, fail = false) =>
    exclusive(async () => {
      log.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      log.push(`end ${name}`);
      if (fail) throw new Error(name);
      return name;
    });
  const results = await Promise.allSettled([job("a", 20), job("b", 5, true), job("c", 1)]);
  assert.deepEqual(log, ["start a", "end a", "start b", "end b", "start c", "end c"]);
  assert.deepEqual(
    results.map((r) => (r.status === "fulfilled" ? r.value : (r.reason as Error).message)),
    ["a", "b", "c"],
  );
});

test("concurrent uploads each come back whole with baselines measured", async () => {
  const { vault, errors } = freshVault();
  const texts = [sampleLog(3000), sampleLog(2000), sampleLog(1000)];
  const metas = await Promise.all(texts.map((t, i) => vault.ingest(fromText(t), { name: `log${i}.log`, level: "fast" })));
  await vault.settled();
  assert.deepEqual(errors, []);
  for (const [i, meta] of metas.entries()) {
    assert.equal(meta.rawBytes, Buffer.byteLength(texts[i]));
    const stored = vault.list().archives.find((m) => m.id === meta.id);
    assert.ok(stored?.baselines && stored.baselines.gzip.bytes > 0 && stored.baselines.zstd.bytes > 0);
  }
});

test("search text splits into a phrase and field filters", () => {
  assert.deepEqual(parseSearchText('service=api level="error" upstream timeout'), {
    phrase: "upstream timeout",
    fields: [
      { key: "service", value: "api" },
      { key: "level", value: "error" },
    ],
  });
  assert.deepEqual(parseSearchText('"a=b" =x'), { phrase: "a=b =x", fields: [] });
  assert.deepEqual(parseSearchText('"connection refused" user=bob'), {
    phrase: "connection refused",
    fields: [{ key: "user", value: "bob" }],
  });
});

test("line times come from JSON fields or the first ISO time in the text", () => {
  assert.equal(lineTime('{"timestamp":"2026-12-16T10:00:00Z","msg":"x"}'), Date.parse("2026-12-16T10:00:00Z"));
  assert.equal(lineTime('{"ts":1765879200}'), 1765879200000);
  assert.equal(lineTime("2026-12-16 10:00:00,123 INFO started"), Date.parse("2026-12-16T10:00:00.123Z"));
  assert.equal(lineTime("2026-12-16T12:00:00+02:00 x"), Date.parse("2026-12-16T10:00:00Z"));
  assert.equal(lineTime("Dec 16 10:00:00 sshd[1]: no year here"), null);
});

test("fields match JSON paths and logfmt keys exactly", () => {
  const filter = (fields: { key: string; value: string }[], ignoreCase = false) => ({ fromMs: null, toMs: null, fields, ignoreCase });
  const json = '{"service":"api","http":{"status":500},"user":"Bob"}';
  assert.ok(keepLine(json, filter([{ key: "http.status", value: "500" }])));
  assert.ok(!keepLine(json, filter([{ key: "service", value: "ap" }])));
  assert.ok(!keepLine(json, filter([{ key: "user", value: "bob" }])));
  assert.ok(keepLine(json, filter([{ key: "user", value: "bob" }], true)));
  assert.ok(keepLine('ts=1 user="bob smith" status=200', filter([{ key: "user", value: "bob smith" }])));
  assert.ok(!keepLine("xuser=bob", filter([{ key: "user", value: "bob" }])));
});

test("fields match inside the line a shipper wrapped, as JSON or logfmt", () => {
  const filter = (fields: { key: string; value: string }[]) => ({ fromMs: null, toMs: null, fields, ignoreCase: false });
  const vector = JSON.stringify({ host: "web1", message: '{"level":"error","user":"alice"}', timestamp: "2026-12-17T10:00:00Z" });
  const fluentBit = JSON.stringify({ date: "2026-12-17T10:00:00Z", log: "INFO order=7 user=alice took 3ms" });
  const otlp = JSON.stringify({ timestamp: "2026-12-17T10:00:00Z", severity: null, body: "user=bob", "log.file.name": "app.log" });
  assert.ok(keepLine(vector, filter([{ key: "level", value: "error" }, { key: "host", value: "web1" }])));
  assert.ok(keepLine(fluentBit, filter([{ key: "user", value: "alice" }])));
  assert.ok(!keepLine(otlp, filter([{ key: "user", value: "alice" }])));
  assert.ok(keepLine(otlp, filter([{ key: "log.file.name", value: "app.log" }])));
  assert.ok(!keepLine(vector, filter([{ key: "missing", value: "x" }])));
});

test("search narrows by field and time range and skips archives outside the range", async () => {
  const { vault } = freshVault();
  const day = (d: number, h: number) => `2026-12-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00Z`;
  const jsonLines = (d: number) =>
    Array.from({ length: 240 }, (_, i) =>
      JSON.stringify({ timestamp: day(d, i % 24), service: i % 3 ? "api" : "billing", msg: "upstream timeout", n: i }),
    ).join("\n") + "\n";
  const early = await vault.ingest(fromText(jsonLines(1)), { name: "early.log", level: "fast", stream: "app" });
  const late = await vault.ingest(fromText(jsonLines(2)), { name: "late.log", level: "fast", stream: "app" });
  await vault.settled();
  assert.equal(vault.get(early.id).firstAt, "2026-12-01T00:00:00.000Z");
  assert.equal(vault.get(late.id).lastAt, "2026-12-02T23:00:00.000Z");

  const run = (query: Record<string, unknown>) => searchVault(vault, searchQuerySchema.parse(query));
  const billing = await run({ phrase: "service=billing timeout", limit: 5000 });
  assert.equal(billing.hits.length, 160);
  assert.ok(billing.hits.every((h) => h.text.includes('"service":"billing"')));
  assert.equal(billing.phrase, "timeout");

  const window = await run({ phrase: "service=api", from: day(2, 5), to: day(2, 6), limit: 5000 });
  assert.equal(window.hits.length, 10);
  assert.deepEqual(window.perArchive.map((a) => a.archiveId), [late.id]);
  assert.ok(window.hits.every((h) => h.text.includes(day(2, 5)) || h.text.includes(day(2, 6))));

  assert.equal((await run({ phrase: "timeout", streams: ["other"] })).hits.length, 0);
  assert.equal((await searchVault(vault, searchQuerySchema.parse({ phrase: "timeout" }), ["someone-else"])).hits.length, 0);
  assert.ok(!searchQuerySchema.safeParse({ phrase: "x", from: day(2, 1), to: day(1, 1) }).success);
  assert.ok(!searchQuerySchema.safeParse({ phrase: '""' }).success);
});
