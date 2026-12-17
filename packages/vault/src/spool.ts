import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Level } from "@ratcatcher/engine";
import { createExclusive } from "./exclusive.ts";
import { SLUG_PATTERN } from "./meta.ts";
import type { Vault } from "./vault.ts";

export interface SpoolConfig {
  dir: string;
  /** A stream's open file is packed once it reaches this size... */
  rollBytes: number;
  /** ...or once its first line is this old. */
  rollMs: number;
  level: Level;
}

interface OpenFile {
  path: string;
  bytes: number;
  openedAt: number;
}

const SPOOL_SUFFIX = ".log";

/**
 * Collects shipped lines per team and stream in plain files and packs each file into an archive
 * when it is big or old enough. Lines are on disk before `append` resolves, so a restart loses
 * nothing: leftover files are packed by `recover`.
 */
export class Spool {
  private readonly config: SpoolConfig;
  private readonly vault: Vault;
  private readonly open = new Map<string, OpenFile>();
  private readonly lanes = new Map<string, <T>(job: () => Promise<T>) => Promise<T>>();

  constructor(vault: Vault, config: SpoolConfig) {
    this.vault = vault;
    this.config = config;
    fs.mkdirSync(config.dir, { recursive: true });
  }

  /** One queue per stream, so appends and rolls on one stream never interleave. */
  private lane(key: string): <T>(job: () => Promise<T>) => Promise<T> {
    let lane = this.lanes.get(key);
    if (!lane) this.lanes.set(key, (lane = createExclusive()));
    return lane;
  }

  async append(team: string, stream: string, lines: readonly string[]): Promise<void> {
    if (!SLUG_PATTERN.test(team) || !SLUG_PATTERN.test(stream)) throw new Error("Bad team or stream name");
    if (lines.length === 0) return;
    const key = `${team}/${stream}`;
    const data = Buffer.from(lines.map((line) => line.replaceAll("\n", " ")).join("\n") + "\n", "utf8");
    await this.lane(key)(async () => {
      let file = this.open.get(key);
      if (!file) {
        const dir = path.join(this.config.dir, team, stream);
        await fs.promises.mkdir(dir, { recursive: true });
        file = { path: path.join(dir, `${Date.now()}-${randomUUID()}${SPOOL_SUFFIX}`), bytes: 0, openedAt: Date.now() };
        this.open.set(key, file);
      }
      await fs.promises.appendFile(file.path, data);
      file.bytes += data.length;
      if (file.bytes >= this.config.rollBytes) await this.roll(key, team, stream);
    });
  }

  private async roll(key: string, team: string, stream: string): Promise<void> {
    const file = this.open.get(key);
    if (!file) return;
    this.open.delete(key);
    await this.pack(file.path, team, stream);
  }

  private async pack(filePath: string, team: string, stream: string): Promise<void> {
    const name = `${stream}-${new Date().toISOString().replaceAll(":", "")}.log`;
    await this.vault.ingest(fs.createReadStream(filePath), { name, level: this.config.level, stream, team });
    await fs.promises.rm(filePath, { force: true });
  }

  /** Packs every stream whose open file is older than the roll age. Call on a timer. */
  async rollAged(now = Date.now()): Promise<void> {
    const due = [...this.open.entries()].filter(([, file]) => now - file.openedAt >= this.config.rollMs);
    for (const [key] of due) {
      const [team, stream] = key.split("/");
      await this.lane(key)(() => this.roll(key, team, stream));
    }
  }

  /** Packs every open file now, for shutdown and tests. */
  async flush(): Promise<void> {
    await this.rollAged(Infinity);
  }

  /** Packs files a stopped process left behind. Call once before accepting lines. */
  async recover(): Promise<number> {
    let packed = 0;
    for (const team of await safeEntries(this.config.dir)) {
      for (const stream of await safeEntries(path.join(this.config.dir, team))) {
        if (!SLUG_PATTERN.test(team) || !SLUG_PATTERN.test(stream)) continue;
        for (const entry of await safeEntries(path.join(this.config.dir, team, stream))) {
          if (!entry.endsWith(SPOOL_SUFFIX)) continue;
          const filePath = path.join(this.config.dir, team, stream, entry);
          if ((await fs.promises.stat(filePath)).size === 0) {
            await fs.promises.rm(filePath);
            continue;
          }
          await this.lane(`${team}/${stream}`)(() => this.pack(filePath, team, stream));
          packed++;
        }
      }
    }
    return packed;
  }
}

async function safeEntries(dir: string): Promise<string[]> {
  try {
    return await fs.promises.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}
