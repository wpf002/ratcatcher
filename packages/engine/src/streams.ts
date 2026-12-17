import zlib from "node:zlib";
import { ArchiveError, ByteReader, ByteWriter } from "./bytes.ts";

export type Level = "fast" | "default" | "max";

const Z = zlib.constants;
const RAW = 0;
const ZSTD = 1;
const BROTLI = 2;
/** Streams smaller than this share one compressed pool so they don't each pay for a header. */
const POOL_BELOW = 2048;

function zstd(buf: Buffer, level: number): Buffer {
  return zlib.zstdCompressSync(buf, {
    params: { [Z.ZSTD_c_compressionLevel]: level, [Z.ZSTD_c_contentSizeFlag]: 0 },
  });
}

/** Cheap size estimate used to choose between column layouts. */
export function probeSize(buf: Buffer): number {
  return zstd(buf, 3).length;
}

export function squeeze(buf: Buffer, level: Level): { codec: number; data: Buffer } {
  let best = { codec: RAW, data: buf };
  const consider = (codec: number, data: Buffer) => {
    if (data.length < best.data.length) best = { codec, data };
  };
  if (buf.length === 0) return best;
  consider(ZSTD, zstd(buf, level === "fast" ? 3 : level === "default" ? 19 : 19));
  if (level === "max") {
    consider(
      BROTLI,
      zlib.brotliCompressSync(buf, {
        params: {
          [Z.BROTLI_PARAM_QUALITY]: 11,
          [Z.BROTLI_PARAM_LGWIN]: 24,
          [Z.BROTLI_PARAM_SIZE_HINT]: buf.length,
        },
      }),
    );
  }
  return best;
}

export function expand(codec: number, data: Buffer, rawLen: number): Buffer {
  let out: Buffer;
  try {
    // maxOutputLength stops a small hostile archive from inflating without limit.
    const opts = { maxOutputLength: Math.max(rawLen, 1) };
    if (codec === RAW) out = data;
    else if (codec === ZSTD) out = zlib.zstdDecompressSync(data, opts);
    else if (codec === BROTLI) out = zlib.brotliDecompressSync(data, opts);
    else throw new ArchiveError(`Unknown codec ${codec}`);
  } catch (err) {
    if (err instanceof ArchiveError) throw err;
    throw new ArchiveError("A compressed block is damaged", { cause: err });
  }
  if (out.length !== rawLen) throw new ArchiveError("A compressed block has the wrong length");
  return out;
}

export class StreamWriter {
  private items: Buffer[] = [];
  private level: Level;
  constructor(level: Level) {
    this.level = level;
  }
  add(buf: Buffer): number {
    this.items.push(buf);
    return this.items.length - 1;
  }
  /** Writes the stream table to `head` and returns the body. */
  finish(head: ByteWriter): Buffer {
    const body: Buffer[] = [];
    const pool: Buffer[] = [];
    head.uint(this.items.length);
    for (const item of this.items) {
      head.uint(item.length);
      if (item.length < POOL_BELOW) {
        pool.push(item);
        continue;
      }
      const { codec, data } = squeeze(item, this.level);
      head.byte(codec);
      head.uint(data.length);
      body.push(data);
    }
    const poolRaw = Buffer.concat(pool);
    const { codec, data } = squeeze(poolRaw, this.level);
    head.uint(poolRaw.length);
    head.byte(codec);
    head.uint(data.length);
    body.push(data);
    return Buffer.concat(body);
  }
}

interface Entry {
  rawLen: number;
  pooled: boolean;
  codec: number;
  off: number;
  len: number;
}

/** Opens streams lazily. `opened` counts bytes actually decompressed. */
export class StreamReader {
  opened = 0;
  private entries: Entry[] = [];
  private pool: Entry;
  private poolData: Buffer | null = null;
  private body: Buffer;

  constructor(head: ByteReader, body: Buffer, limit: number) {
    this.body = body;
    const n = head.count(head.buf.length, "stream count");
    let off = 0;
    let poolOff = 0;
    for (let i = 0; i < n; i++) {
      const rawLen = head.count(limit, "stream size");
      if (rawLen < POOL_BELOW) {
        this.entries.push({ rawLen, pooled: true, codec: 0, off: poolOff, len: rawLen });
        poolOff += rawLen;
      } else {
        const codec = head.byte();
        const len = head.uint();
        this.entries.push({ rawLen, pooled: false, codec, off, len });
        off += len;
      }
    }
    const rawLen = head.uint();
    if (rawLen !== poolOff) throw new ArchiveError("Damaged stream table");
    this.pool = { rawLen, pooled: false, codec: head.byte(), off, len: head.uint() };
    if (off + this.pool.len !== body.length) throw new ArchiveError("Damaged stream table");
  }
  private open(e: Entry): Buffer {
    this.opened += e.rawLen;
    return expand(e.codec, this.body.subarray(e.off, e.off + e.len), e.rawLen);
  }
  get(id: number): Buffer {
    const e = this.entries[id];
    if (!e) throw new ArchiveError("Archive points at a missing stream");
    if (!e.pooled) return this.open(e);
    this.poolData ??= this.open(this.pool);
    return this.poolData.subarray(e.off, e.off + e.len);
  }
}
