import { z } from "zod";

export const LEVELS = ["fast", "default", "max"] as const;
export const levelSchema = z.enum(LEVELS);

const baselineSchema = z.strictObject({
  bytes: z.number().int().nonnegative(),
  ms: z.number().nonnegative(),
});

export const archiveMetaSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1).max(200),
  createdAt: z.iso.datetime(),
  level: levelSchema,
  rawBytes: z.number().int().nonnegative(),
  packedBytes: z.number().int().positive(),
  lines: z.number().int().nonnegative(),
  packMs: z.number().nonnegative(),
  /** Null until the background gzip and zstd measurements finish. */
  baselines: z.strictObject({ gzip: baselineSchema, zstd: baselineSchema }).nullable(),
});

export type ArchiveMeta = z.infer<typeof archiveMetaSchema>;
export type Baseline = z.infer<typeof baselineSchema>;

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Archive ids become file names, so anything outside the UUID shape is refused before it reaches a path. */
export function isArchiveId(value: string): boolean {
  return ID_PATTERN.test(value);
}

const NAME_LIMIT = 200;
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f/\\]/g;

/** Keeps the last path segment of an uploaded file name and drops characters that don't belong in a label. */
export function cleanName(raw: string): string {
  const lastSegment = raw.split(/[/\\]/).pop() ?? "";
  const cleaned = lastSegment.replace(UNSAFE_NAME_CHARS, "").trim().slice(0, NAME_LIMIT);
  return cleaned === "" ? "untitled.log" : cleaned;
}
