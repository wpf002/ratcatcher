#!/usr/bin/env node
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { finished } from "node:stream/promises";
import { parseArgs } from "node:util";
import { Archive, pack } from "./archive.ts";
import type { Level } from "./streams.ts";

const HELP = `Ratcatcher: shrink logs and search them without unpacking.

  rat pack <file...>              Compress. Writes <file>.rat and keeps the original.
      -o, --output <path>         Where to write (one input only). Use - as the input for stdin.
      --fast | --max              Quicker, or smaller and slower.
  rat find <phrase> <path...>     Search archives, or folders of archives.
      -i, --ignore-case           Ignore upper and lower case (A to Z only).
      -c, --count                 Print how many lines match.
      -n, --line-number           Show line numbers.
      -m, --max-count <n>         Stop after n lines per archive.
  rat unpack <file.rat>           Restore the original file.
      -o, --output <path>         Where to write. Use - for stdout.
  rat info <file.rat...>          Show sizes and layout.
  rat verify <file.rat...>        Check every byte against the stored checksums.

  pack and unpack won't replace a file unless you add --force.
`;

class UsageError extends Error {}

const size = (n: number) => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let u = 0;
  while (n >= 1000 && u < units.length - 1) {
    n /= 1000;
    u++;
  }
  return `${u === 0 ? n : n.toFixed(n < 10 ? 2 : 1)} ${units[u]}`;
};
const ratio = (raw: number, packed: number) => `${(raw / Math.max(packed, 1)).toFixed(1)}x smaller`;

/** Write through a temp file so a crash or a full disk never leaves a half-written result. */
async function writeSafely<T>(target: string, force: boolean, fill: (out: fs.WriteStream) => Promise<T>): Promise<T> {
  if (!force && fs.existsSync(target)) throw new UsageError(`${target} already exists. Add --force to replace it.`);
  const tmp = `${target}.tmp-${process.pid}`;
  const out = fs.createWriteStream(tmp, { flags: "wx" });
  const done = finished(out);
  done.catch(() => {});
  try {
    const result = await Promise.race([fill(out), done.then(() => Promise.reject(new Error("Output closed early")))]);
    out.end();
    await done;
    // link() fails if the target appeared meanwhile; rename() would silently replace it.
    if (force) fs.renameSync(tmp, target);
    else {
      try {
        fs.linkSync(tmp, target);
        fs.unlinkSync(tmp);
      } catch (err) {
        // Some drives (exFAT, network shares) have no hard links, so check once more and rename.
        if ((err as NodeJS.ErrnoException).code === "EEXIST" || fs.existsSync(target)) throw err;
        fs.renameSync(tmp, target);
      }
    }
    return result as T;
  } catch (err) {
    out.destroy();
    await done.catch(() => {});
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function archivesIn(paths: string[]): string[] {
  return paths.flatMap((p) => {
    if (!fs.statSync(p).isDirectory()) return [p];
    const found = fs
      .readdirSync(p, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".rat"))
      .map((e) => path.join(e.parentPath, e.name))
      .sort();
    if (found.length === 0) throw new UsageError(`No .rat files in ${p}`);
    return found;
  });
}

function withArchive<T>(file: string, use: (a: Archive) => T): T {
  const a = new Archive(file);
  try {
    return use(a);
  } finally {
    a.close();
  }
}

async function print(data: string | Buffer): Promise<void> {
  if (!process.stdout.write(data)) await once(process.stdout, "drain");
}

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        output: { type: "string", short: "o" },
        force: { type: "boolean" },
        fast: { type: "boolean" },
        max: { type: "boolean" },
        "ignore-case": { type: "boolean", short: "i" },
        count: { type: "boolean", short: "c" },
        "line-number": { type: "boolean", short: "n" },
        "max-count": { type: "string", short: "m" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  const { values: o, positionals } = parsed;
  const [command, ...args] = positionals;
  if (o.help || !command || command === "help") {
    await print(HELP);
    return command || o.help ? 0 : 2;
  }
  const need = (what: string) => {
    if (args.length === 0) throw new UsageError(`rat ${command} needs ${what}. Run rat --help to see how.`);
  };

  switch (command) {
    case "pack": {
      need("a file");
      if (o.fast && o.max) throw new UsageError("Pick --fast or --max, not both.");
      if (o.output && args.length > 1) throw new UsageError("--output works with one input at a time.");
      const level: Level = o.fast ? "fast" : o.max ? "max" : "default";
      for (const file of args) {
        const stdin = file === "-";
        if (stdin && !o.output) throw new UsageError("Packing from stdin needs --output.");
        if (!stdin && !fs.statSync(file).isFile()) throw new UsageError(`${file} isn't a regular file.`);
        const target = o.output ?? `${file}.rat`;
        const input = stdin ? process.stdin : fs.createReadStream(file, { highWaterMark: 1 << 20 });
        const r = await writeSafely(target, o.force ?? false, (out) => pack(input, out, { level }));
        console.error(`${target}: ${size(r.rawBytes)} to ${size(r.packedBytes)}, ${ratio(r.rawBytes, r.packedBytes)}`);
      }
      return 0;
    }
    case "unpack": {
      need("an archive");
      if (args.length > 1) throw new UsageError("Unpack one archive at a time.");
      const [file] = args;
      const target = o.output ?? (file.endsWith(".rat") ? file.slice(0, -4) : `${file}.out`);
      const a = new Archive(file);
      try {
        if (target === "-") for (const b of a.unpack()) await print(b);
        else {
          await writeSafely(target, o.force ?? false, async (out) => {
            for (const b of a.unpack()) if (!out.write(b)) await once(out, "drain");
          });
          console.error(`${target}: ${size(a.rawBytes)}, checksum matches`);
        }
      } finally {
        a.close();
      }
      return 0;
    }
    case "find": {
      const [phrase, ...paths] = args;
      if (!phrase || paths.length === 0) throw new UsageError("rat find needs a phrase and at least one archive.");
      const limit = o["max-count"] === undefined ? undefined : Number(o["max-count"]);
      if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
        throw new UsageError("--max-count needs a whole number above zero.");
      }
      const files = archivesIn(paths);
      const tty = process.stdout.isTTY;
      let any = false;
      for (const file of files) {
        const a = new Archive(file);
        const label = files.length > 1 ? `${file}:` : "";
        try {
          let total = 0;
          for (const r of a.find(phrase, { ignoreCase: o["ignore-case"], withText: !o.count, limit })) {
            total += r.count;
            let text = "";
            for (const m of r.matches) {
              // Logs can carry terminal control codes planted by an attacker. Don't run them.
              const line = tty ? m.latin1.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "?") : m.latin1;
              text += Buffer.from(label).toString("latin1") + (o["line-number"] ? `${m.line}:` : "") + line + "\n";
              if (text.length > 1 << 16) {
                await print(Buffer.from(text, "latin1"));
                text = "";
              }
            }
            if (text) await print(Buffer.from(text, "latin1"));
          }
          if (o.count) await print(`${label}${total}\n`);
          any ||= total > 0;
        } finally {
          a.close();
        }
      }
      return any ? 0 : 1;
    }
    case "info": {
      need("an archive");
      for (const file of archivesIn(args)) {
        withArchive(file, (a) => {
          const infos = a.blocks.map((b) => a.segment(b).info());
          const structured = infos.filter((i) => i.mode === "structured");
          const sum = (f: (i: (typeof infos)[number]) => number) => structured.reduce((n, i) => n + f(i), 0);
          process.stdout.write(
            `${file}\n  Original   ${size(a.rawBytes)}\n  Packed     ${size(a.packedBytes)}, ${ratio(a.rawBytes, a.packedBytes)}\n` +
              `  Blocks     ${infos.length}, ${structured.length} split into patterns\n` +
              `  Patterns   ${sum((i) => i.templates)} across ${sum((i) => i.columns)} columns\n  SHA-256    ${a.sha256}\n`,
          );
        });
      }
      return 0;
    }
    case "verify": {
      need("an archive");
      let bad = 0;
      for (const file of archivesIn(args)) {
        try {
          withArchive(file, (a) => {
            for (const _ of a.unpack());
          });
          await print(`${file}: OK\n`);
        } catch (err) {
          bad++;
          await print(`${file}: ${(err as Error).message}\n`);
        }
      }
      return bad ? 1 : 0;
    }
    default:
      throw new UsageError(`Unknown command "${command}". Run rat --help to see the list.`);
  }
}

// `rat find ... | head` closes the pipe early. That's normal, not an error.
process.stdout.on("error", (err: NodeJS.ErrnoException) => process.exit(err.code === "EPIPE" ? 0 : 2));
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: Error) => {
    console.error(`rat: ${err.message}`);
    process.exitCode = 2;
  },
);
