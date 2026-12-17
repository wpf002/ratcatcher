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
import { timeSpan } from "./line-filter.ts";
import {
  type ArchiveMeta,
  archiveMetaSchema,
  type Baseline,
  cleanName,
  DEFAULT_STREAM,
  DEFAULT_TEAM,
  isArchiveId,
} from "./meta.ts";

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
  let span: { first: number; last: number } | null = null;
  for await (const line of lines) {
    const found = timeSpan([line]);
    if (found) span = span ? { first: Math.min(span.first, found.first), last: Math.max(span.last, found.last) } : found;
  }
  return span;
}

export type BackgroundErrorHandler = (err: unknown, context: { archiveId: string; task: string }) => void;

export class Vault {
  readonly config: Pick<VaultConfig, "dataDir" | "maxUploadBytes">;
  private readonly onBackgroundError: BackgroundErrorHandler;
  private readonly measuring = new Map<string, Promise<void>>();
  private readonly timed = createExclusive();

  constructor(config: Pick<VaultConfig, "dataDir" | "maxUploadBytes">, options: { onBackgroundError: BackgroundErrorHandler }) {
    this.config = config;
    this.onBackgroundError = options.onBackgroundError;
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

  archivePath(id: string): string {
    const file = this.pathFor(id, "rat");
    if (!fs.existsSync(file)) throw new VaultError("not_found", "No archive with that id.");
    return file;
  }

  list(): ListResult {
    const archives: ArchiveMeta[] = [];
    const unreadable: string[] = [];
    for (const entry of fs.readdirSync(this.config.dataDir)) {
      if (!entry.endsWith(".json")) continue;
      const parsed = archiveMetaSchema.safeParse(this.readJson(path.join(this.config.dataDir, entry)));
      if (parsed.success && fs.existsSync(this.pathFor(parsed.data.id, "rat"))) archives.push(parsed.data);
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

  /** Runs `use` with the archive open and always closes it afterwards. */
  withArchive<T>(id: string, use: (archive: Archive, meta: ArchiveMeta) => T): T {
    const meta = this.get(id);
    const archive = new Archive(this.archivePath(id));
    try {
      return use(archive, meta);
    } finally {
      archive.close();
    }
  }

  details(id: string): ArchiveDetails {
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

  verify(id: string): VerifyResult {
    const started = performance.now();
    try {
      this.withArchive(id, (archive) => {
        for (const _block of archive.unpack());
      });
      return { ok: true, ms: performance.now() - started, message: "Every byte matches its checksum." };
    } catch (err) {
      if (err instanceof VaultError) throw err;
      return { ok: false, ms: performance.now() - started, message: (err as Error).message };
    }
  }

  /** The original file as a stream. The archive is closed when the stream ends or is destroyed. */
  originalStream(id: string): { meta: ArchiveMeta; stream: Readable } {
    const meta = this.get(id);
    const archive = new Archive(this.archivePath(id));
    function* blocks(): Generator<Buffer> {
      try {
        yield* archive.unpack();
      } finally {
        archive.close();
      }
    }
    return { meta, stream: Readable.from(blocks(), { objectMode: false }) };
  }

  remove(id: string): void {
    const rat = this.pathFor(id, "rat");
    const json = this.pathFor(id, "json");
    if (!fs.existsSync(json) && !fs.existsSync(rat)) throw new VaultError("not_found", "No archive with that id.");
    fs.rmSync(json, { force: true });
    fs.rmSync(rat, { force: true });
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
      this.writeMeta({
        ...meta,
        firstAt: span ? new Date(span.first).toISOString() : null,
        lastAt: span ? new Date(span.last).toISOString() : null,
        baselines: { gzip, zstd },
      });
    } catch (err) {
      this.onBackgroundError(err, { archiveId: meta.id, task: "baselines" });
    }
  }
}
