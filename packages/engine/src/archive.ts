import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import type { Writable } from "node:stream";
import zlib from "node:zlib";
import { ArchiveError, ByteReader, ByteWriter } from "./bytes.ts";
import { encodeSegment, type Query, Segment } from "./segment.ts";
import type { Level } from "./streams.ts";

const MAGIC = Buffer.from("RATC\x01", "latin1");
const TRAILER = 4 + 4 + MAGIC.length;
const BLOCK = 32 * 1024 * 1024;
/** A single line longer than this gets cut in two. Also the most one block may claim to hold. */
const BLOCK_CAP = 128 * 1024 * 1024;

export interface PackOptions {
  level?: Level;
  blockSize?: number;
}
export interface PackResult {
  rawBytes: number;
  packedBytes: number;
  lines: number;
}

/** Cut a byte stream into blocks that end on a line break. */
async function* blocks(input: AsyncIterable<Buffer>, size: number): AsyncGenerator<Buffer> {
  let parts: Buffer[] = [];
  let total = 0;
  let lookAgainAt = size;
  for await (const chunk of input) {
    parts.push(chunk);
    total += chunk.length;
    while (total >= lookAgainAt) {
      const buf = Buffer.concat(parts, total);
      let cut = buf.lastIndexOf(10, size - 1) + 1;
      if (cut === 0) cut = buf.indexOf(10, size) + 1;
      if (cut === 0 || cut > BLOCK_CAP) cut = total >= BLOCK_CAP ? BLOCK_CAP : 0;
      if (cut === 0) {
        // One enormous line. Wait for twice as much before searching again.
        parts = [buf];
        lookAgainAt = Math.min(total * 2, BLOCK_CAP);
        break;
      }
      yield buf.subarray(0, cut);
      parts = [buf.subarray(cut)];
      total -= cut;
      lookAgainAt = size;
    }
  }
  if (total > 0) yield Buffer.concat(parts, total);
}

function countNewlines(buf: Buffer): number {
  let n = 0;
  for (let at = buf.indexOf(10); at >= 0; at = buf.indexOf(10, at + 1)) n++;
  return n;
}

/** Compress `input` into `out`. Every block is unpacked and compared before it is written. */
export async function pack(input: AsyncIterable<Buffer>, out: Writable, opts: PackOptions = {}): Promise<PackResult> {
  const level = opts.level ?? "default";
  const size = Math.min(Math.max(opts.blockSize ?? BLOCK, 1), BLOCK_CAP);
  const sha = createHash("sha256");
  const table = new ByteWriter();
  let count = 0;
  let rawBytes = 0;
  let packedBytes = 0;
  let newlines = 0;
  let lastByte = 10;
  const write = async (buf: Buffer) => {
    packedBytes += buf.length;
    if (!out.write(buf)) await once(out, "drain");
  };
  await write(MAGIC);
  for await (const raw of blocks(input, size)) {
    const data = encodeSegment(raw, level);
    if (!new Segment(data, raw.length).decode().equals(raw)) {
      throw new Error("Self-check failed: a block did not unpack to the same bytes. Nothing was saved.");
    }
    const nl = countNewlines(raw);
    table.uint(data.length);
    table.uint(raw.length);
    table.uint(nl);
    table.uint(zlib.crc32(raw));
    sha.update(raw);
    await write(data);
    count++;
    rawBytes += raw.length;
    newlines += nl;
    lastByte = raw[raw.length - 1];
  }
  const foot = new ByteWriter();
  foot.uint(count);
  const footer = Buffer.concat([foot.done(), table.done(), sha.digest()]);
  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(footer.length, 0);
  tail.writeUInt32LE(zlib.crc32(footer), 4);
  await write(Buffer.concat([footer, tail, MAGIC]));
  return { rawBytes, packedBytes, lines: newlines + (lastByte === 10 ? 0 : 1) };
}

interface BlockRef {
  offset: number;
  packed: number;
  raw: number;
  newlines: number;
  crc: number;
  firstLine: number;
}

export interface Match {
  /** 1-based. */
  line: number;
  /** The line's bytes, one character per byte. Use `toText` for display. */
  latin1: string;
}

export const toText = (latin1: string): string => Buffer.from(latin1, "latin1").toString("utf8");

export class Archive {
  readonly path: string;
  readonly packedBytes: number;
  readonly rawBytes: number;
  readonly sha256: string;
  readonly blocks: readonly BlockRef[];
  private fd: number;

  constructor(path: string) {
    this.path = path;
    this.fd = fs.openSync(path, "r");
    try {
      const size = fs.fstatSync(this.fd).size;
      if (size < MAGIC.length + TRAILER + 33 || !this.read(0, MAGIC.length).equals(MAGIC)) {
        throw new ArchiveError("Not a Ratcatcher archive");
      }
      const tail = this.read(size - TRAILER, TRAILER);
      const len = tail.readUInt32LE(0);
      if (!tail.subarray(8).equals(MAGIC) || len < 33 || len > size - TRAILER - MAGIC.length) {
        throw new ArchiveError("Archive is cut short or damaged");
      }
      const footer = this.read(size - TRAILER - len, len);
      if (zlib.crc32(footer) !== tail.readUInt32LE(4)) throw new ArchiveError("Archive index is damaged");
      const r = new ByteReader(footer);
      const n = r.count(len, "block count");
      const refs: BlockRef[] = [];
      let offset = MAGIC.length;
      let firstLine = 1;
      let raw = 0;
      for (let i = 0; i < n; i++) {
        const b: BlockRef = {
          offset,
          firstLine,
          packed: r.uint(),
          raw: r.count(BLOCK_CAP, "block size"),
          newlines: r.uint(),
          crc: r.uint(),
        };
        offset += b.packed;
        firstLine += b.newlines;
        raw += b.raw;
        refs.push(b);
      }
      if (offset !== size - TRAILER - len) throw new ArchiveError("Archive index is damaged");
      this.sha256 = r.take(32).toString("hex");
      this.blocks = refs;
      this.packedBytes = size;
      this.rawBytes = raw;
    } catch (err) {
      fs.closeSync(this.fd);
      throw err;
    }
  }

  private read(offset: number, len: number): Buffer {
    const buf = Buffer.allocUnsafe(len);
    let got = 0;
    while (got < len) {
      const n = fs.readSync(this.fd, buf, got, len - got, offset + got);
      if (n === 0) throw new ArchiveError("Archive is cut short");
      got += n;
    }
    return buf;
  }

  segment(b: BlockRef): Segment {
    return new Segment(this.read(b.offset, b.packed), b.raw);
  }

  /** Original bytes, block by block. Each block's checksum is tested before it is handed over. */
  *unpack(): Generator<Buffer> {
    const sha = createHash("sha256");
    for (const b of this.blocks) {
      const raw = this.segment(b).decode();
      if (zlib.crc32(raw) !== b.crc) throw new ArchiveError("Checksum mismatch: the archive is damaged");
      sha.update(raw);
      yield raw;
    }
    if (sha.digest("hex") !== this.sha256) throw new ArchiveError("Checksum mismatch: the archive is damaged");
  }

  /** Search block by block. Lines are only rebuilt when `withText` is set. */
  *find(phrase: string, opts: { ignoreCase?: boolean; withText?: boolean; limit?: number } = {}) {
    if (phrase === "") throw new RangeError("The search phrase is empty");
    if (phrase.includes("\n")) throw new RangeError("A search phrase can't span lines");
    const query: Query = { text: Buffer.from(phrase, "utf8").toString("latin1"), ignoreCase: opts.ignoreCase ?? false };
    let left = opts.limit ?? Infinity;
    for (const b of this.blocks) {
      if (left <= 0) return;
      const seg = this.segment(b);
      const hits = seg.search(query);
      const lines = hits.lines.length > left ? hits.lines.slice(0, left) : hits.lines;
      left -= lines.length;
      const text = opts.withText ? seg.readLines(lines) : [];
      yield {
        count: lines.length,
        opened: hits.opened,
        matches: text.map((latin1, i): Match => ({ line: b.firstLine + lines[i], latin1 })),
      };
    }
  }

  count(phrase: string, ignoreCase = false): number {
    let n = 0;
    for (const r of this.find(phrase, { ignoreCase })) n += r.count;
    return n;
  }

  close(): void {
    fs.closeSync(this.fd);
  }
}
