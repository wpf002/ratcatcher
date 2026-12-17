import type { ArchiveMeta } from "./meta.ts";

/** S3 Standard list price for the first 50 TB in us-east-1, USD per GB-month. */
export const S3_PRICE_PER_GB_MONTH = 0.023;
const BYTES_PER_GB = 1e9;

export function compressionRatio(rawBytes: number, packedBytes: number): number {
  return rawBytes / Math.max(packedBytes, 1);
}

/**
 * Weissman score against a baseline compressor: alpha * (r / r_base) * (log T_base / log T).
 * Times are in milliseconds and shifted by one so sub-millisecond runs keep a positive logarithm.
 */
export function weissmanScore(input: {
  ratio: number;
  baselineRatio: number;
  ms: number;
  baselineMs: number;
  alpha?: number;
}): number {
  const alpha = input.alpha ?? 1;
  const timeTerm = Math.log(1 + input.baselineMs) / Math.max(Math.log(1 + input.ms), Number.EPSILON);
  return alpha * (input.ratio / Math.max(input.baselineRatio, Number.EPSILON)) * timeTerm;
}

/** Null while the gzip baseline is still being measured. */
export function archiveWeissman(meta: ArchiveMeta): number | null {
  if (meta.baselines === null) return null;
  return weissmanScore({
    ratio: compressionRatio(meta.rawBytes, meta.packedBytes),
    baselineRatio: compressionRatio(meta.rawBytes, meta.baselines.gzip.bytes),
    ms: meta.packMs,
    baselineMs: meta.baselines.gzip.ms,
  });
}

export interface VaultSummary {
  archives: number;
  rawBytes: number;
  packedBytes: number;
  /** Totals over the archives whose gzip and zstd baselines are known, so the four sizes compare like for like. */
  measured: { archives: number; rawBytes: number; packedBytes: number; gzipBytes: number; zstdBytes: number };
  lines: number;
  ratio: number;
  savedBytes: number;
  savedPerMonthUsd: number;
}

function measuredTotals(metas: readonly ArchiveMeta[]): VaultSummary["measured"] {
  const totals = { archives: 0, rawBytes: 0, packedBytes: 0, gzipBytes: 0, zstdBytes: 0 };
  for (const meta of metas) {
    if (meta.baselines === null) continue;
    totals.archives++;
    totals.rawBytes += meta.rawBytes;
    totals.packedBytes += meta.packedBytes;
    totals.gzipBytes += meta.baselines.gzip.bytes;
    totals.zstdBytes += meta.baselines.zstd.bytes;
  }
  return totals;
}

export function summarize(metas: readonly ArchiveMeta[]): VaultSummary {
  const total = (pick: (meta: ArchiveMeta) => number) => metas.reduce((sum, meta) => sum + pick(meta), 0);
  const rawBytes = total((m) => m.rawBytes);
  const packedBytes = total((m) => m.packedBytes);
  const savedBytes = Math.max(rawBytes - packedBytes, 0);
  return {
    archives: metas.length,
    rawBytes,
    packedBytes,
    measured: measuredTotals(metas),
    lines: total((m) => m.lines),
    ratio: metas.length === 0 ? 0 : compressionRatio(rawBytes, packedBytes),
    savedBytes,
    savedPerMonthUsd: (savedBytes / BYTES_PER_GB) * S3_PRICE_PER_GB_MONTH,
  };
}
