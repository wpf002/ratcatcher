import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { finished } from "node:stream/promises";
import zlib from "node:zlib";
import { Archive, pack } from "./archive.ts";
import type { Level } from "./streams.ts";

/** Usage: node src/bench.ts <file...> [-- <search phrase>] */
const Z = zlib.constants;
const args = process.argv.slice(2);
const split = args.indexOf("--");
const files = split < 0 ? args : args.slice(0, split);
const phrase = split < 0 ? null : args.slice(split + 1).join(" ");
if (files.length === 0) {
  console.error("Usage: pnpm bench <file...> [-- <search phrase>]");
  process.exit(2);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rat-bench-"));
const zstd = (raw: Buffer, level: number) =>
  zlib.zstdCompressSync(raw, {
    params: { [Z.ZSTD_c_compressionLevel]: level, [Z.ZSTD_c_windowLog]: 27 },
    pledgedSrcSize: raw.length,
  });

async function rat(file: string, level: Level): Promise<string> {
  const target = path.join(tmp, `${level}.rat`);
  const out = fs.createWriteStream(target);
  await pack(fs.createReadStream(file, { highWaterMark: 1 << 20 }), out, { level });
  out.end();
  await finished(out);
  return target;
}

function median(run: () => void, times = 5): number {
  const t: number[] = [];
  for (let i = 0; i < times; i++) {
    const s = performance.now();
    run();
    t.push(performance.now() - s);
  }
  return t.sort((a, b) => a - b)[times >> 1];
}

try {
  for (const file of files) {
    const raw = fs.readFileSync(file);
    const rows: { name: string; bytes: number; ms: number }[] = [];
    const time = async (name: string, run: () => number | Promise<number>) => {
      const s = performance.now();
      const bytes = await run();
      rows.push({ name, bytes, ms: performance.now() - s });
    };
    await time("gzip -6", () => zlib.gzipSync(raw, { level: 6 }).length);
    await time("zstd -3", () => zstd(raw, 3).length);
    await time("zstd -19", () => zstd(raw, 19).length);
    try {
      await time("xz -9e", () => execFileSync("xz", ["-9e", "-T1", "-c", file], { maxBuffer: 2 ** 31 - 1 }).length);
    } catch {
      console.error("xz isn't installed, skipping it");
    }
    for (const level of ["fast", "default", "max"] as const) {
      await time(`rat ${level}`, async () => fs.statSync(await rat(file, level)).size);
    }
    const base = rows[0];
    console.log(`\n${path.basename(file)} (${(raw.length / 1e6).toFixed(1)} MB)`);
    console.log("  method        bytes    ratio   pack ms   Weissman");
    for (const r of rows) {
      // The score from the show: ratio and log-time, both relative to gzip.
      const w = (base.bytes / r.bytes) * (Math.log(base.ms) / Math.log(Math.max(r.ms, 2)));
      console.log(
        `  ${r.name.padEnd(11)}${String(r.bytes).padStart(8)}${(raw.length / r.bytes).toFixed(1).padStart(9)}${r.ms.toFixed(0).padStart(10)}${w.toFixed(2).padStart(11)}`,
      );
    }
    if (phrase) {
      const target = path.join(tmp, "default.rat");
      const z = path.join(tmp, "z19");
      fs.writeFileSync(z, zstd(raw, 19));
      const needle = Buffer.from(phrase);
      const scan = (buf: Buffer) => {
        let n = 0;
        for (let at = buf.indexOf(needle); at >= 0; ) {
          n++;
          const nl = buf.indexOf(10, at);
          at = nl < 0 ? -1 : buf.indexOf(needle, nl + 1);
        }
        return n;
      };
      let a = 0;
      let b = 0;
      const tr = median(() => {
        const ar = new Archive(target);
        a = ar.count(phrase);
        ar.close();
      });
      const tz = median(() => {
        b = scan(zlib.zstdDecompressSync(fs.readFileSync(z)));
      });
      if (a !== b) throw new Error(`Search disagreed: ${a} against ${b}`);
      console.log(`  find "${phrase}": ${a} lines. rat ${tr.toFixed(1)} ms, zstd unpack and scan ${tz.toFixed(1)} ms`);
    }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
