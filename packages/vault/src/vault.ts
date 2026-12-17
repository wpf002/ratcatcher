import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { performance } from "node:perf_hooks";
import { Readable, Transform, Writable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { Archive, pack, type Level, type PackResult, type SegmentInfo } from "@ratcatcher/engine";
import type { VaultConfig } from "./config.ts";
import { createExclusive } from "./exclusive.ts";
import { lineTime } from "./line-filter.ts";
import {
  type ArchiveMeta,
  archiveMetaSchema,
  type Baseline,
  cleanName,
  DEFAULT_STREAM,
  DEFAULT_TEAM,
  isArchiveId,
} from "./meta.ts";
import type { S3Remote } from "./remote.ts";

export type VaultErrorCode = "not_found" | "too_large" | "invalid";

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  constructor(code: VaultErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

export interface BlockDetail {
  index: number;
  rawBytes: number;
  packedBytes: number;
  lines: number;
  info: SegmentInfo;
}

export interface ArchiveDetails {
  meta: ArchiveMeta;
  sha256: string;
  blocks: BlockDetail[];
}

export interface VerifyResult {
  ok: boolean;
  ms: number;
  message: string;
}

export interface ListResult {
  archives: ArchiveMeta[];
  unreadable: string[];
}

const GZIP_LEVEL = 9;
const ZSTD_LEVEL = 19;
const READ_CHUNK = 1 << 20;
const INCOMING_DIR = ".incoming";

class ByteCounter extends Writable {
  bytes = 0;
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    this.bytes += chunk.length;
    done();
  }
}

function sizeLimit(maxBytes: number, onBytes: (n: number) => void): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      onBytes(seen);
      if (seen > maxBytes) {
        done(new VaultError("too_large", `File is larger than the ${Math.round(maxBytes / 2 ** 20)} MB upload limit.`));
        return;
      }
      done(null, chunk);
    },
  });
}

async function timedBaseline(rawPath: string, compressor: Transform): Promise<Baseline> {
  const counter = new ByteCounter();
  const started = performance.now();
  await pipeline(fs.createReadStream(rawPath, { highWaterMark: READ_CHUNK }), compressor, counter);
  return { bytes: counter.bytes, ms: performance.now() - started };
}

async function packTimed(rawPath: string, ratPath: string, level: Level): Promise<{ packed: PackResult; packMs: number }> {
  const started = performance.now();
  const out = fs.createWriteStream(ratPath, { flags: "wx" });
  const packed = await pack(fs.createReadStream(rawPath, { highWaterMark: READ_CHUNK }), out, { level }).catch(
    (err: unknown) => {
      out.destroy();
      throw err;
    },
  );
  out.end();
  await finished(out);
  return { packed, packMs: performance.now() - started };
}

async function fileTimeSpan(rawPath: string): Promise<{ first: number; last: number } | null> {
  const lines = readline.createInterface({
    input: fs.createReadStream(rawPath, { encoding: "utf8", highWaterMark: READ_CHUNK }),
    crlfDelay: Infinity,
  });
  let first = Infinity;
  let last = -Infinity;
  for await (const line of lines) {
    const at = lineTime(line);
    if (at === null) continue;
    if (at < first) first = at;
    if (at > last) last = at;
  }
  return first === Infinity ? null : { first, last };
}

export type BackgroundErrorHandler = (err: unknown, context: { archiveId: string; task: string }) => void;

export interface VaultOptions {
  onBackgroundError: BackgroundErrorHandler;
  /** When set, every archive is copied to the bucket and the local folder becomes a cache. */
  remote?: S3Remote | null;
  /** Local bytes of replicated archives to keep before the least recently used are dropped. */
  cacheBytes?: number;
}

/** Where an archive lives in the bucket: grouped by team, stream and day so a person can browse it. */
function remoteKey(meta: ArchiveMeta, extension: "rat" | "json"): string {
  const day = meta.createdAt.slice(0, 10).replaceAll("-", "/");
  return `${meta.team}/${meta.stream}/${day}/${meta.id}.${extension}`;
}

export class Vault {
  readonly config: Pick<VaultConfig, "dataDir" | "maxUploadBytes">;
  private readonly onBackgroundError: BackgroundErrorHandler;
  private readonly measuring = new Map<string, Promise<void>>();
  private readonly timed = createExclusive();
  private readonly remote: S3Remote | null;
  private readonly cacheBytes: number;

  constructor(config: Pick<VaultConfig, "dataDir" | "maxUploadBytes">, options: VaultOptions) {
    this.config = config;
    this.onBackgroundError = options.onBackgroundError;
    this.remote = options.remote ?? null;
    this.cacheBytes = options.cacheBytes ?? Infinity;
    const incoming = path.join(config.dataDir, INCOMING_DIR);
    // Anything left here is from a process that stopped mid-upload; no archive points at it.
    fs.rmSync(incoming, { recursive: true, force: true });
    fs.mkdirSync(incoming, { recursive: true });
  }

  isMeasuring(id: string): boolean {
    return this.measuring.has(id);
  }

  /** Resolves once every background baseline measurement has finished. */
  async settled(): Promise<void> {
    await Promise.all(this.measuring.values());
  }

  private writeMeta(meta: ArchiveMeta): void {
    const tmp = path.join(this.config.dataDir, INCOMING_DIR, `${meta.id}.${randomUUID()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(archiveMetaSchema.parse(meta), null, 2), { flag: "wx" });
    fs.renameSync(tmp, this.pathFor(meta.id, "json"));
  }

  private pathFor(id: string, extension: "rat" | "json"): string {
    if (!isArchiveId(id)) throw new VaultError("not_found", "No archive with that id.");
    return path.join(/*turbopackIgnore: true*/ this.config.dataDir, `${id}.${extension}`);
  }

  /** A local path to the archive file, fetched from the bucket if the cache dropped it. */
  async archivePath(id: string): Promise<string> {
    return this.ensureLocal(this.get(id));
  }

  list(): ListResult {
    const archives: ArchiveMeta[] = [];
    const unreadable: string[] = [];
    for (const entry of fs.readdirSync(this.config.dataDir)) {
      if (!entry.endsWith(".json")) continue;
      const parsed = archiveMetaSchema.safeParse(this.readJson(path.join(this.config.dataDir, entry)));
      const present = parsed.success && (parsed.data.replicated || fs.existsSync(this.pathFor(parsed.data.id, "rat")));
      if (parsed.success && present) archives.push(parsed.data);
      else unreadable.push(entry);
    }
    archives.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { archives, unreadable };
  }

  private readJson(file: string): unknown {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      if (err instanceof SyntaxError) return null;
      throw err;
    }
  }

  get(id: string): ArchiveMeta {
    const file = this.pathFor(id, "json");
    if (!fs.existsSync(file)) throw new VaultError("not_found", "No archive with that id.");
    const parsed = archiveMetaSchema.safeParse(this.readJson(file));
    if (!parsed.success) throw new VaultError("invalid", "This archive's metadata is damaged.");
    return parsed.data;
  }

  /** The archive's local path, downloading it from the bucket first when the cache dropped it. */
  private async ensureLocal(meta: ArchiveMeta): Promise<string> {
    const file = this.pathFor(meta.id, "rat");
    if (fs.existsSync(file)) {
      const now = new Date();
      fs.utimesSync(file, now, now);
      return file;
    }
    if (!this.remote || !meta.replicated) throw new VaultError("not_found", "No archive with that id.");
    const tmp = path.join(this.config.dataDir, INCOMING_DIR, `${meta.id}.${randomUUID()}.rat`);
    try {
      if (!(await this.remote.getFile(remoteKey(meta, "rat"), tmp))) {
        throw new VaultError("not_found", "This archive is missing from the bucket.");
      }
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    await this.evictCache(meta.id);
    return file;
  }

  /** Runs `use` with the archive open and always closes it afterwards. */
  async withArchive<T>(id: string, use: (archive: Archive, meta: ArchiveMeta) => T): Promise<T> {
    const meta = this.get(id);
    const archive = new Archive(await this.ensureLocal(meta));
    try {
      return use(archive, meta);
    } finally {
      archive.close();
    }
  }

  async details(id: string): Promise<ArchiveDetails> {
    return this.withArchive(id, (archive, meta) => ({
      meta,
      sha256: archive.sha256,
      blocks: archive.blocks.map((block, index) => ({
        index,
        rawBytes: block.raw,
        packedBytes: block.packed,
        lines: block.newlines,
        info: archive.segment(block).info(),
      })),
    }));
  }

  async verify(id: string): Promise<VerifyResult> {
    const started = performance.now();
    try {
      await this.withArchive(id, (archive) => {
        for (const _block of archive.unpack());
      });
      return { ok: true, ms: performance.now() - started, message: "Every byte matches its checksum." };
    } catch (err) {
      if (err instanceof VaultError) throw err;
      return { ok: false, ms: performance.now() - started, message: (err as Error).message };
    }
  }

  /** The original file as a stream. The archive is closed when the stream ends or is destroyed. */
  async originalStream(id: string): Promise<{ meta: ArchiveMeta; stream: Readable }> {
    const meta = this.get(id);
    const archive = new Archive(await this.ensureLocal(meta));
    function* blocks(): Generator<Buffer> {
      try {
        yield* archive.unpack();
      } finally {
        archive.close();
      }
    }
    return { meta, stream: Readable.from(blocks(), { objectMode: false }) };
  }

  async remove(id: string): Promise<ArchiveMeta | null> {
    const rat = this.pathFor(id, "rat");
    const json = this.pathFor(id, "json");
    if (!fs.existsSync(json) && !fs.existsSync(rat)) throw new VaultError("not_found", "No archive with that id.");
    const meta = archiveMetaSchema.safeParse(this.readJson(json));
    if (meta.success && meta.data.replicated && this.remote) {
      await this.remote.delete([remoteKey(meta.data, "rat"), remoteKey(meta.data, "json")]);
    }
    fs.rmSync(json, { force: true });
    fs.rmSync(rat, { force: true });
    return meta.success ? meta.data : null;
  }

  /**
   * Packs an upload and records it. gzip and zstd baselines are measured afterwards on the same bytes,
   * so the caller gets the archive as soon as it is packed and checked.
   */
  async ingest(
    input: Readable,
    options: { name: string; level: Level; stream?: string; team?: string },
  ): Promise<ArchiveMeta> {
    const id = randomUUID();
    const rawPath = path.join(this.config.dataDir, INCOMING_DIR, `${id}.log`);
    const ratTmp = path.join(this.config.dataDir, INCOMING_DIR, `${id}.rat`);
    let rawBytes = 0;
    let handedOff = false;
    try {
      await pipeline(
        input,
        sizeLimit(this.config.maxUploadBytes, (n) => {
          rawBytes = n;
        }),
        fs.createWriteStream(rawPath, { flags: "wx" }),
      );
      if (rawBytes === 0) throw new VaultError("invalid", "The file is empty.");

      const { packed, packMs } = await this.timed(() => packTimed(rawPath, ratTmp, options.level));

      const meta: ArchiveMeta = {
        id,
        name: cleanName(options.name),
        stream: options.stream ?? DEFAULT_STREAM,
        team: options.team ?? DEFAULT_TEAM,
        firstAt: null,
        lastAt: null,
        createdAt: new Date().toISOString(),
        level: options.level,
        rawBytes: packed.rawBytes,
        packedBytes: packed.packedBytes,
        lines: packed.lines,
        packMs,
        replicated: false,
        baselines: null,
      };
      fs.renameSync(ratTmp, this.pathFor(id, "rat"));
      this.writeMeta(meta);
      handedOff = true;
      const job = this.measureInBackground(meta, rawPath).finally(() => {
        this.measuring.delete(id);
        fs.rmSync(rawPath, { force: true });
      });
      this.measuring.set(id, job);
      return meta;
    } finally {
      if (!handedOff) fs.rmSync(rawPath, { force: true });
      fs.rmSync(ratTmp, { force: true });
    }
  }

  private async measureInBackground(meta: ArchiveMeta, rawPath: string): Promise<void> {
    try {
      // Untimed, but queued with the timed jobs so it never competes with one for the CPU.
      const span = await this.timed(() => fileTimeSpan(rawPath));
      const gzip = await this.timed(() => timedBaseline(rawPath, zlib.createGzip({ level: GZIP_LEVEL })));
      const zstd = await this.timed(() =>
        timedBaseline(
          rawPath,
          zlib.createZstdCompress({ params: { [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL } }),
        ),
      );
      // The archive may have been deleted while this ran.
      if (!fs.existsSync(this.pathFor(meta.id, "json"))) return;
      const measured: ArchiveMeta = {
        ...meta,
        firstAt: span ? new Date(span.first).toISOString() : null,
        lastAt: span ? new Date(span.last).toISOString() : null,
        baselines: { gzip, zstd },
      };
      this.writeMeta(measured);
      await this.replicate(measured);
    } catch (err) {
      this.onBackgroundError(err, { archiveId: meta.id, task: "baselines" });
    }
  }

  /** Copies an archive and its metadata to the bucket. Metadata goes last, so a listed archive is whole. */
  private async replicate(meta: ArchiveMeta): Promise<void> {
    if (!this.remote || meta.replicated) return;
    const done = { ...meta, replicated: true };
    await this.remote.putFile(remoteKey(meta, "rat"), this.pathFor(meta.id, "rat"));
    await this.remote.putText(remoteKey(meta, "json"), JSON.stringify(archiveMetaSchema.parse(done), null, 2));
    if (fs.existsSync(this.pathFor(meta.id, "json"))) this.writeMeta(done);
    await this.evictCache(meta.id);
  }

  /** Drops the least recently used replicated archives until the cache fits. `keep` is never dropped. */
  private async evictCache(keep: string): Promise<void> {
    if (this.cacheBytes === Infinity) return;
    const cached = this.list()
      .archives.filter((meta) => meta.replicated && meta.id !== keep)
      .map((meta) => ({ file: this.pathFor(meta.id, "rat") }))
      .filter(({ file }) => fs.existsSync(file))
      .map(({ file }) => ({ file, stat: fs.statSync(file) }))
      .sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs);
    const keepFile = this.pathFor(keep, "rat");
    let total = cached.reduce((sum, c) => sum + c.stat.size, fs.existsSync(keepFile) ? fs.statSync(keepFile).size : 0);
    for (const { file, stat } of cached) {
      if (total <= this.cacheBytes) break;
      await fs.promises.rm(file, { force: true });
      total -= stat.size;
    }
  }

  /**
   * Brings this folder in line with the bucket: uploads archives that never made it, and records
   * archives other servers wrote. Call once at startup.
   */
  async syncRemote(): Promise<{ uploaded: number; discovered: number }> {
    if (!this.remote) return { uploaded: 0, discovered: 0 };
    let uploaded = 0;
    for (const meta of this.list().archives) {
      if (meta.replicated || meta.baselines === null || this.measuring.has(meta.id)) continue;
      await this.replicate(meta);
      uploaded++;
    }
    let discovered = 0;
    for await (const key of this.remote.list(".json")) {
      const id = path.basename(key, ".json");
      if (!isArchiveId(id) || fs.existsSync(this.pathFor(id, "json"))) continue;
      const parsed = archiveMetaSchema.safeParse(JSON.parse((await this.remote.getText(key)) ?? "null"));
      if (!parsed.success || parsed.data.id !== id) continue;
      this.writeMeta({ ...parsed.data, replicated: true });
      discovered++;
    }
    return { uploaded, discovered };
  }
}
