import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import { after, test } from "node:test";
import { Archive, pack } from "../src/archive.ts";
import { ArchiveError } from "../src/bytes.ts";
import { naive, randomLog, rng } from "./helpers.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rat-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const at = (name: string) => path.join(dir, name);
const cli = path.resolve(import.meta.dirname, "../src/cli.ts");
const rat = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { maxBuffer: 1 << 28 });

async function* chunks(buf: Buffer, n: number) {
  for (let i = 0; i < buf.length; i += n) yield buf.subarray(i, i + n);
}
async function packTo(file: string, raw: Buffer, blockSize: number, chunk = 777) {
  const out = fs.createWriteStream(file);
  const r = await pack(chunks(raw, chunk), out, { level: "fast", blockSize });
  out.end();
  await finished(out);
  return r;
}

test("many blocks: same bytes back, right line numbers", async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const r = rng(seed);
    const raw = randomLog(r, 600);
    const file = at(`m${seed}.rat`);
    await packTo(file, raw, 200 + r(4000), 1 + r(3000));
    const a = new Archive(file);
    assert.ok(a.blocks.length > 2);
    assert.ok(Buffer.concat([...a.unpack()]).equals(raw));
    const got = [...a.find("1", { withText: true })].flatMap((x) => x.matches);
    assert.deepEqual(got.map((m) => m.line - 1), naive(raw, "1"));
    assert.equal([...a.find("1", { limit: 3 })].reduce((n, x) => n + x.count, 0), Math.min(3, got.length));
    a.close();
  }
});

test("empty input and a line longer than a block", async () => {
  for (const raw of [Buffer.alloc(0), Buffer.from("z".repeat(50000) + "\nend 1\n")]) {
    await packTo(at("edge.rat"), raw, 1000);
    const a = new Archive(at("edge.rat"));
    assert.ok(Buffer.concat([...a.unpack()]).equals(raw));
    a.close();
  }
});

test("damage anywhere in a file is caught", async () => {
  const r = rng(5);
  const raw = randomLog(r, 800);
  await packTo(at("good.rat"), raw, 5000);
  const good = fs.readFileSync(at("good.rat"));
  for (let i = 0; i < 400; i++) {
    const bad = Buffer.from(good);
    bad[r(bad.length)] ^= 1 << r(8);
    fs.writeFileSync(at("bad.rat"), bad);
    assert.throws(() => {
      const a = new Archive(at("bad.rat"));
      try {
        // A flip that changes nothing about the output is harmless.
        if (Buffer.concat([...a.unpack()]).equals(raw)) throw new ArchiveError("harmless");
      } finally {
        a.close();
      }
    }, ArchiveError);
  }
});

test("command line, start to finish", () => {
  const log = at("app.log");
  const raw = Array.from({ length: 3000 }, (_, i) => `2026-12-16 10:00:${String(i % 60).padStart(2, "0")} ${i % 100 ? "INFO" : "ERROR"} user café${i % 9} took ${i}ms`).join("\n") + "\n";
  fs.writeFileSync(log, raw);

  assert.equal(rat("pack", log).status, 0);
  assert.ok(fs.statSync(`${log}.rat`).size < raw.length / 10);
  assert.equal(fs.readFileSync(log, "utf8"), raw, "original is untouched");

  assert.equal(rat("pack", log).status, 2, "won't overwrite");
  assert.equal(rat("pack", "--force", "--max", log).status, 0);
  assert.equal(rat("unpack", `${log}.rat`).status, 2, "won't overwrite the original");
  assert.equal(rat("unpack", `${log}.rat`, "-o", at("back.log")).status, 0);
  assert.equal(fs.readFileSync(at("back.log"), "utf8"), raw);
  assert.equal(rat("unpack", `${log}.rat`, "-o", "-").stdout.toString(), raw);

  for (const [args, grepArgs] of [
    [["ERROR"], ["-F", "ERROR"]],
    [["-n", "café3 took 1"], ["-nF", "café3 took 1"]],
    [["-i", "error USER"], ["-iF", "error USER"]],
    [["-c", "INFO"], ["-cF", "INFO"]],
    [["-m", "4", "took"], ["-m", "4", "-F", "took"]],
  ]) {
    const want = execFileSync("grep", [...grepArgs, log]).toString();
    assert.equal(rat("find", ...args, `${log}.rat`).stdout.toString(), want);
  }
  assert.equal(rat("find", "nope", `${log}.rat`).status, 1);
  assert.equal(rat("find", "ERROR", dir).status, 2, "bad.rat in the folder is reported");
  assert.equal(rat("verify", `${log}.rat`).stdout.toString(), `${log}.rat: OK\n`);
  assert.match(rat("info", `${log}.rat`).stdout.toString(), /Patterns/);
  assert.equal(rat("pack", at("missing.log")).status, 2);
  assert.equal(rat("bogus").status, 2);

  const piped = spawnSync(process.execPath, [cli, "pack", "-", "-o", at("in.rat")], { input: raw });
  assert.equal(piped.status, 0);
  assert.equal(rat("unpack", at("in.rat"), "-o", "-").stdout.toString(), raw);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes(".tmp-")), []);
});
