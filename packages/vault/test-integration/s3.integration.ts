import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, before, test } from "node:test";
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { S3Remote, type S3Settings } from "../src/remote.ts";
import { searchQuerySchema, searchVault } from "../src/search.ts";
import { Vault } from "../src/vault.ts";

// Runs against a throwaway MinIO server. Needs the `minio` binary on PATH: brew install minio/stable/minio.
const ACCESS_KEY = "ratcatcher-test";
const SECRET_KEY = "ratcatcher-test-secret";
const BUCKET = "rat-archives";
const STARTUP_TIMEOUT_MS = 15_000;

let server: ReturnType<typeof spawn>;
let settings: S3Settings;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function waitForServer(url: string): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const ready = await fetch(`${url}/minio/health/ready`).then((r) => r.ok, () => false);
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("MinIO did not start");
}

before(async () => {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rat-minio-"));
  server = spawn("minio", ["server", dir, "--address", `127.0.0.1:${port}`, "--quiet"], {
    env: { ...process.env, MINIO_ROOT_USER: ACCESS_KEY, MINIO_ROOT_PASSWORD: SECRET_KEY },
    stdio: "ignore",
  });
  const endpoint = `http://127.0.0.1:${port}`;
  await waitForServer(endpoint);
  process.env.AWS_ACCESS_KEY_ID = ACCESS_KEY;
  process.env.AWS_SECRET_ACCESS_KEY = SECRET_KEY;
  settings = { bucket: BUCKET, region: "us-east-1", prefix: "logs/", endpoint, forcePathStyle: true };
  const client = new S3Client({ region: settings.region, endpoint, forcePathStyle: true });
  await client.send(new CreateBucketCommand({ Bucket: BUCKET }));
});

after(() => {
  server.kill();
});

function vaultFor(dataDir: string, cacheBytes = Infinity): { vault: Vault; errors: unknown[] } {
  const errors: unknown[] = [];
  const vault = new Vault(
    { dataDir, maxUploadBytes: 64 * 1024 * 1024 },
    { onBackgroundError: (err) => errors.push(err), remote: new S3Remote(settings), cacheBytes },
  );
  return { vault, errors };
}

const sample = (tag: string) =>
  Array.from({ length: 3000 }, (_, i) => `2026-12-16T10:00:${String(i % 60).padStart(2, "0")}Z INFO ${tag} request ${i}\n`).join("");

async function text(vault: Vault, id: string): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of (await vault.originalStream(id)).stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

test("archives reach the bucket, survive cache eviction, and another server finds them", async () => {
  const first = vaultFor(fs.mkdtempSync(path.join(os.tmpdir(), "rat-s3-a-")), 1);
  const a = await first.vault.ingest(Readable.from([sample("alpha")]), { name: "a.log", level: "fast", stream: "api" });
  const b = await first.vault.ingest(Readable.from([sample("beta")]), { name: "b.log", level: "fast", stream: "api" });
  await first.vault.settled();
  assert.deepEqual(first.errors, []);
  assert.ok(first.vault.get(a.id).replicated && first.vault.get(b.id).replicated);
  // A 1-byte cache keeps at most the archive just used, so at least one was dropped locally.
  const localRats = fs.readdirSync(first.vault.config.dataDir).filter((f) => f.endsWith(".rat"));
  assert.ok(localRats.length <= 1, `kept ${localRats.length}`);
  assert.equal(await text(first.vault, a.id), sample("alpha"));
  assert.equal(await text(first.vault, b.id), sample("beta"));
  const hits = await searchVault(first.vault, searchQuerySchema.parse({ phrase: "alpha request 2999" }));
  assert.equal(hits.hits.length, 1);

  const second = vaultFor(fs.mkdtempSync(path.join(os.tmpdir(), "rat-s3-b-")));
  assert.deepEqual(await second.vault.syncRemote(), { uploaded: 0, discovered: 2 });
  assert.equal(await text(second.vault, b.id), sample("beta"));
  assert.equal((await second.vault.verify(a.id)).ok, true);

  await second.vault.remove(a.id);
  const third = vaultFor(fs.mkdtempSync(path.join(os.tmpdir(), "rat-s3-c-")));
  assert.deepEqual(await third.vault.syncRemote(), { uploaded: 0, discovered: 1 });
});
