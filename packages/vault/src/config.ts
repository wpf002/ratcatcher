import path from "node:path";
import { z } from "zod";
import type { S3Settings } from "./remote.ts";

const DEFAULT_MAX_UPLOAD_MB = 2048;
const DEFAULT_ROLL_MB = 64;
const DEFAULT_ROLL_SECONDS = 300;
const MS_PER_SECOND = 1000;
const DEFAULT_CACHE_MB = 10240;
const DEFAULT_S3_REGION = "us-east-1";
const BYTES_PER_MB = 1024 * 1024;

const envSchema = z.object({
  RAT_DATA_DIR: z.string().min(1).optional(),
  RAT_MAX_UPLOAD_MB: z.coerce.number().int().positive().default(DEFAULT_MAX_UPLOAD_MB),
  RAT_ROLL_MB: z.coerce.number().int().positive().max(1024).default(DEFAULT_ROLL_MB),
  RAT_ROLL_SECONDS: z.coerce.number().int().positive().default(DEFAULT_ROLL_SECONDS),
  RAT_S3_BUCKET: z.string().min(3).max(63).optional(),
  RAT_S3_REGION: z.string().min(1).default(DEFAULT_S3_REGION),
  RAT_S3_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  RAT_S3_PREFIX: z
    .string()
    .regex(/^([A-Za-z0-9!_.*'()-]+\/)*$/, "RAT_S3_PREFIX must be empty or end with /.")
    .default(""),
  RAT_S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("false"),
  RAT_CACHE_MB: z.coerce.number().int().positive().default(DEFAULT_CACHE_MB),
});

export interface VaultConfig {
  dataDir: string;
  maxUploadBytes: number;
  /** Shipped lines are packed once a stream's spool file reaches this size or age. */
  rollBytes: number;
  rollMs: number;
  /** Null keeps archives on local disk only. */
  s3: S3Settings | null;
  /** Local bytes of archives already in the bucket to keep before dropping the least used. */
  cacheBytes: number;
}

/** Reads the vault settings from the environment and throws with every problem listed if any is wrong. */
/** Drops variables set to an empty string, so a copied example file with blank lines means "unset". */
export function withoutBlankValues(env: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1].trim() !== ""),
  );
}

export function loadVaultConfig(env: Record<string, string | undefined> = process.env): VaultConfig {
  const parsed = envSchema.safeParse(withoutBlankValues(env));
  if (!parsed.success) {
    throw new Error(`Invalid vault configuration: ${z.prettifyError(parsed.error)}`);
  }
  return {
    // The data folder is chosen at run time, so bundlers must not try to trace it.
    dataDir: path.resolve(/*turbopackIgnore: true*/ parsed.data.RAT_DATA_DIR ?? "data"),
    maxUploadBytes: parsed.data.RAT_MAX_UPLOAD_MB * BYTES_PER_MB,
    rollBytes: parsed.data.RAT_ROLL_MB * BYTES_PER_MB,
    rollMs: parsed.data.RAT_ROLL_SECONDS * MS_PER_SECOND,
    s3: parsed.data.RAT_S3_BUCKET
      ? {
          bucket: parsed.data.RAT_S3_BUCKET,
          region: parsed.data.RAT_S3_REGION,
          prefix: parsed.data.RAT_S3_PREFIX,
          endpoint: parsed.data.RAT_S3_ENDPOINT,
          forcePathStyle: parsed.data.RAT_S3_FORCE_PATH_STYLE === "true",
        }
      : null,
    cacheBytes: parsed.data.RAT_CACHE_MB * BYTES_PER_MB,
  };
}
