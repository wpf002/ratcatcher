/** Thrown when an archive is damaged or was not written by Ratcatcher. */
export class ArchiveError extends Error {
  override name = "ArchiveError";
}

export class ByteWriter {
  private buf = Buffer.allocUnsafe(4096);
  private pos = 0;

  private need(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    const next = Buffer.allocUnsafe(Math.max(this.buf.length * 2, this.pos + n));
    this.buf.copy(next, 0, 0, this.pos);
    this.buf = next;
  }
  byte(v: number): void {
    this.need(1);
    this.buf[this.pos++] = v;
  }
  /** Unsigned LEB128, safe up to Number.MAX_SAFE_INTEGER. */
  uint(v: number): void {
    this.need(8);
    while (v >= 128) {
      this.buf[this.pos++] = (v % 128) | 128;
      v = Math.floor(v / 128);
    }
    this.buf[this.pos++] = v;
  }
  str(s: string): void {
    this.uint(s.length);
    this.need(s.length);
    this.pos += this.buf.write(s, this.pos, "latin1");
  }
  done(): Buffer {
    return Buffer.from(this.buf.subarray(0, this.pos));
  }
}

/** Bounds-checked reader. Archives may come from anywhere, so nothing is trusted. */
export class ByteReader {
  pos = 0;
  readonly buf: Buffer;
  constructor(buf: Buffer) {
    this.buf = buf;
  }
  byte(): number {
    if (this.pos >= this.buf.length) throw new ArchiveError("Archive is truncated");
    return this.buf[this.pos++];
  }
  uint(): number {
    let v = 0;
    let scale = 1;
    for (let i = 0; i < 8; i++) {
      const b = this.byte();
      v += (b & 127) * scale;
      if (b < 128) {
        if (!Number.isSafeInteger(v)) break;
        return v;
      }
      scale *= 128;
    }
    throw new ArchiveError("Archive contains an invalid number");
  }
  /** Read a count and refuse anything above `max` before it is used to allocate. */
  count(max: number, what: string): number {
    const v = this.uint();
    if (v > max) throw new ArchiveError(`Archive claims an impossible ${what} (${v})`);
    return v;
  }
  take(n: number): Buffer {
    if (n > this.buf.length - this.pos) throw new ArchiveError("Archive is truncated");
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  str(): string {
    return this.take(this.uint()).toString("latin1");
  }
}

/** Split integers into byte planes: all low bytes, then the next byte, and so on. */
export function toPlanes(nums: Float64Array): Buffer {
  let max = 0;
  for (let i = 0; i < nums.length; i++) if (nums[i] > max) max = nums[i];
  let width = 1;
  for (let m = max; m >= 256; m = Math.floor(m / 256)) width++;
  const n = nums.length;
  const out = Buffer.allocUnsafe(n * width);
  for (let i = 0; i < n; i++) {
    let v = nums[i];
    for (let w = 0; w < width; w++) {
      const hi = Math.floor(v / 256);
      out[w * n + i] = v - hi * 256;
      v = hi;
    }
  }
  return out;
}

export function fromPlanes(buf: Buffer, n: number): Float64Array {
  const out = new Float64Array(n);
  if (n === 0) return out;
  const width = buf.length / n;
  if (!Number.isInteger(width) || width < 1 || width > 7) throw new ArchiveError("Damaged number column");
  let scale = 1;
  for (let w = 0; w < width; w++) {
    const off = w * n;
    for (let i = 0; i < n; i++) out[i] += buf[off + i] * scale;
    scale *= 256;
  }
  return out;
}
